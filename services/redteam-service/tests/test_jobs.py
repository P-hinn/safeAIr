from concurrent.futures import ThreadPoolExecutor
from unittest.mock import Mock

from app import jobs


def test_parallel_requests_respect_the_limit(tmp_path, monkeypatch):
    monkeypatch.setattr(jobs, "_JOBS", {})
    monkeypatch.setattr(jobs, "LOG_DIR", tmp_path)
    monkeypatch.setattr(jobs, "tool_available", lambda _: True)
    process = Mock()
    process.poll.return_value = None
    start = Mock(return_value=process)
    monkeypatch.setattr(jobs.subprocess, "Popen", start)

    def try_start(_):
        try:
            return jobs.start_job("promptfoo-version")
        except jobs.ScanLimitError:
            return None

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(try_start, range(16)))
    assert sum(job is not None for job in results) == jobs.MAX_RUNNING_JOBS
    assert start.call_count == len(jobs.list_jobs()) == jobs.MAX_RUNNING_JOBS


def test_logs_bounded_and_missing_file(tmp_path):
    job = Mock(log_file=tmp_path / "test.log")
    assert jobs.job_log_tail(job) == ""
    job.log_file.write_text("a" * 100_000 + "\nvorletzte\nletzte")
    assert jobs.job_log_tail(job, 2) == "vorletzte\nletzte"
    assert len(jobs.job_log_tail(job)) <= jobs.MAX_LOG_BYTES
