#!/bin/sh
# Deploys AgentCraft to Cloud Run (asia-south1) from this folder, using the Dockerfile.
# Run it by hand only when you are ready to go live: `sh scripts/deploy.sh`.
#
# Before the first run:
#   1. Store the two secrets in Secret Manager as gemini-api-key and key-pepper, and grant the
#      Cloud Run service account roles/secretmanager.secretAccessor.
#   2. Export PUBLIC_BASE_URL and the four FIREBASE_* values in this shell (not secrets, but
#      project-specific, so they are not written here). On the very first deploy, use any
#      https URL, read the real service URL from the output, then deploy again with it.
#   3. Add the run.app domain to Firebase Authentication -> Settings -> Authorized domains.
set -eu

: "${PUBLIC_BASE_URL:?Export PUBLIC_BASE_URL (the service URL)}"
: "${FIREBASE_PROJECT_ID:?Export FIREBASE_PROJECT_ID}"
: "${FIREBASE_API_KEY:?Export FIREBASE_API_KEY}"
: "${FIREBASE_AUTH_DOMAIN:?Export FIREBASE_AUTH_DOMAIN}"
: "${FIREBASE_APP_ID:?Export FIREBASE_APP_ID}"

# One instance only. Cloud Run has no disk, so tables live in the container's memory; set
# DATABASE_URL as well to keep servers and keys across restarts.
gcloud run deploy agentcraft \
  --source . \
  --region asia-south1 \
  --allow-unauthenticated \
  --min-instances 0 \
  --max-instances 1 \
  --set-secrets "GEMINI_API_KEY=gemini-api-key:latest,KEY_PEPPER=key-pepper:latest" \
  --set-env-vars "PUBLIC_BASE_URL=${PUBLIC_BASE_URL},FIREBASE_PROJECT_ID=${FIREBASE_PROJECT_ID},FIREBASE_API_KEY=${FIREBASE_API_KEY},FIREBASE_AUTH_DOMAIN=${FIREBASE_AUTH_DOMAIN},FIREBASE_APP_ID=${FIREBASE_APP_ID},GEMINI_MODEL=gemini-flash-lite-latest"

echo "Deployed. Check it with: node scripts/smoke.mjs ${PUBLIC_BASE_URL}"
