import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from threading import Barrier
from uuid import uuid4

import pytest

from app import db

PATH = "/v1/policies"
BODY = {"name": "Eine Vorlage", "config": {"language": "de"}}


def key():
    return {"Idempotency-Key": str(uuid4())}


def test_repeat_after_lost_create_response_survives_restart(client):
    headers = key()
    response = client.post(PATH, headers=headers, json=BODY)
    assert response.status_code == 201
    db.init_db()
    retry = client.post(PATH, headers=headers, json={**BODY, "name": " Eine Vorlage "})
    assert retry.status_code == 201
    assert retry.json() == response.json()
    assert len(db.list_policies()) == len(db.DEFAULT_POLICIES) + 1
    # Ein bewusst neuer Entwurf darf dieselben Werte besitzen.
    assert client.post(PATH, headers=key(), json=BODY).json()["id"] != response.json()["id"]
    first = client.post(PATH, json=BODY).json()
    assert client.post(PATH, json=BODY).json()["id"] != first["id"]


@pytest.mark.parametrize("change", ["name", "config", "changed", "deleted", "method"])
def test_repeat_cannot_overwrite_or_restore_a_different_policy(client, change):
    headers = key()
    policy = client.post(PATH, json=BODY, headers=headers).json()
    policy_id = policy["id"]
    updated = {**BODY, "name": "Ein neuer Name"}
    retry = BODY
    if change == "config":
        retry = {**BODY, "config": {"language": "en"}}
    if change == "name":
        retry = updated
    if change == "changed":
        assert db.update_policy(policy_id, policy["name"], policy["config"], 1)
    if change == "deleted":
        assert db.delete_policy(policy_id, 1)
    before = db.list_policies()
    if change == "method":
        response = client.put(f"{PATH}/{policy_id}?revision=1", headers=headers, json=retry)
    else:
        response = client.post(PATH, headers=headers, json=retry)
    assert response.status_code == 409
    assert response.json()["detail"]["error"]["code"] == "policy_write_conflict"
    assert db.list_policies() == before


@pytest.mark.parametrize("query", ["", "?revision=1"])
def test_repeat_after_lost_update_response_does_not_increment_revision(client, query):
    policy_id = client.post(PATH, json=BODY).json()["id"]
    other = client.post(PATH, json=BODY).json()["id"]
    headers = key()
    updates = {**BODY, "name": "Änderung"}
    url = f"{PATH}/{policy_id}"
    first = client.put(url + query, json=updates, headers=headers)
    retry = client.put(url + query, json=updates, headers=headers)
    assert retry.status_code == first.status_code == 200
    assert retry.json() == first.json()
    assert retry.json()["revision"] == 2
    assert client.put(url + "?revision=2", json=updates, headers=headers).status_code == 409
    assert client.put(f"{PATH}/{other}" + query, json=updates, headers=headers).status_code == 409
    assert client.post(PATH, json=updates, headers=headers).status_code == 409
    assert db.get_policy(other)["revision"] == 1
    latest = db.update_policy(policy_id, "Neuer", first.json()["config"], 2)
    assert client.put(url + query, json=updates, headers=headers).status_code == 409
    assert db.get_policy(policy_id) == latest


def test_invalid_or_failed_writes_do_not_reserve_a_key(client):
    malformed = client.post(PATH, json=BODY, headers={"Idempotency-Key": "private Notiz"})
    assert malformed.status_code == 422 and "private Notiz" not in malformed.text
    headers = key()
    assert client.post(PATH, json={**BODY, "name": ""}, headers=headers).status_code == 422
    assert client.put(PATH + "/standard", json=BODY, headers=headers).status_code == 409
    assert client.post(PATH, json=BODY, headers=headers).status_code == 201


def test_simultaneous_retries_commit_one_policy_and_one_update(client):
    ready = Barrier(12)
    headers = key()

    def create(_):
        ready.wait(timeout=5)
        response = client.post(PATH, json=BODY, headers=headers)
        assert response.status_code == 201
        return response.json()["id"]

    with ThreadPoolExecutor(max_workers=ready.parties) as pool:
        ids = set(pool.map(create, range(ready.parties)))
        assert len(ids) == 1
        identifier = ids.pop()
        headers = key()

        def change(_):
            ready.wait(timeout=5)
            response = client.put(f"{PATH}/{identifier}?revision=1", json=BODY, headers=headers)
            assert response.status_code == 200
            return response.json()["revision"]

        assert set(pool.map(change, range(ready.parties))) == {2}
    assert db.get_policy(identifier)["revision"] == 2
    assert len(db.list_policies()) == len(db.DEFAULT_POLICIES) + 1


def test_receipts_omit_content_and_expire_on_next_write(client):
    headers = key()
    first = client.post(PATH, json=BODY, headers=headers).json()
    with closing(sqlite3.connect(db.DATA_DIR / "safair.db")) as connection, connection:
        receipt = connection.execute("SELECT * FROM policy_writes").fetchone()
        assert first["id"] in receipt
        assert BODY["name"] not in str(receipt) and "language" not in str(receipt)
        connection.execute("UPDATE policy_writes SET created_at = datetime('now', '-8 days')")
    assert client.post(PATH, json=BODY, headers=key()).status_code == 201
    with closing(sqlite3.connect(db.DATA_DIR / "safair.db")) as connection:
        assert connection.execute("SELECT count(*) FROM policy_writes").fetchone()[0] == 1
