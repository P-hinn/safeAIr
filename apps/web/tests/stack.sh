#!/bin/sh
# Temporäre lokale Installation ohne Anbieterzugänge oder gemeinsame Datenbank.
set -eu
cd "$(dirname "$0")/../../.."
port=${TEST_PORT_BASE:-43100}
case "$port" in
  *[!0-9]*|0*|??????*) echo "TEST_PORT_BASE muss eine Portnummer sein." >&2; exit 2 ;;
esac
if [ "$port" -lt 1024 ] || [ "$port" -gt 65529 ]; then
  echo "TEST_PORT_BASE muss zwischen 1024 und 65529 liegen." >&2
  exit 2
fi
project="safair-test-$(openssl rand -hex 8)"
empty_env=$(mktemp)
unset OPENAI_API_KEY ANTHROPIC_API_KEY AWS_REGION AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN \
  GOOGLE_APPLICATION_CREDENTIALS GCP_PROJECT_ID OLLAMA_URL LAKERA_GUARD_API_KEY NEMO_CONFIG_PATH \
  OPENAI_PROCESS_MODEL OPENAI_TRANSCRIPTION_MODEL MODERATION_MODEL GUARDRAILS_ENGINE PII_LANGUAGES \
  TRUST_PROXY COOKIE_SECURE
export SAFAIR_BIND_ADDRESS=127.0.0.1
export WEB_PORT=$port GATEWAY_PORT=$((port + 1)) PII_PORT=$((port + 2))
export GUARDRAILS_PORT=$((port + 3)) MODERATION_PORT=$((port + 4))
export ORCHESTRATOR_PORT=$((port + 5)) REDTEAM_PORT=$((port + 6))
export SMOKE_URL="http://127.0.0.1:$WEB_PORT"
export NUXT_PUBLIC_API_BASE="http://127.0.0.1:$GATEWAY_PORT" CORS_ORIGINS="$SMOKE_URL"
SITE_PASSWORD=$(openssl rand -hex 24)
SESSION_SECRET=$(openssl rand -hex 48)
export SITE_PASSWORD SESSION_SECRET

test_compose() {
  docker compose -p "$project" --env-file "$empty_env" -f docker-compose.yml -f apps/web/tests/fixtures/model.yml "$@"
}
clean_test_stack() {
  test_compose down --volumes --rmi local
  rm -f "$empty_env"
}
trap clean_test_stack EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
echo "Temporärer Teststack $project auf $SMOKE_URL"
test_compose up -d --build --wait --wait-timeout 240
node apps/web/tests/stackDocs.ts
test_compose exec -T orchestrator python -I - < apps/web/tests/stack_pii.py
test_compose exec -T orchestrator python -I - < apps/web/tests/stack_chat.py
(cd apps/web && npm run test:browser)
