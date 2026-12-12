#!/usr/bin/env bash
# Call a protected endpoint on your deployment.
#   APP_URL=https://your-app.vercel.app CRON_SECRET=... ./scripts/admin.sh <command> [arg]
#
#   webhooks             register the Shopify product webhooks (idempotent)
#   render <variantId>   force a re-render of one variant
#   tag <shopify-tag>    force a re-render of every variant with that product tag
#   template <uuid>      show a Placid template's layers, to check the layer contract
#   refresh              run the hourly safety-net job now
set -euo pipefail
: "${APP_URL:?set APP_URL}" "${CRON_SECRET:?set CRON_SECRET}"
auth=(-H "Authorization: Bearer $CRON_SECRET")
# --fail-with-body: print the JSON error and exit non-zero on any HTTP error, so a failed
# webhook registration or render can't look like success in a script.
curl() { command curl -sS --fail-with-body "$@"; }

case "${1:-}" in
  webhooks) curl -X POST "$APP_URL/api/admin/register-webhooks" "${auth[@]}" ;;
  render)   curl -X POST "$APP_URL/api/render/${2:?variant id}?force=1" "${auth[@]}" ;;
  tag)      curl -X POST "$APP_URL/api/admin/render-tag/${2:?tag}?force=1" "${auth[@]}" ;;
  template) curl "$APP_URL/api/admin/template/${2:?template uuid}" "${auth[@]}" ;;
  refresh)  curl "$APP_URL/api/cron/refresh" "${auth[@]}" ;;
  *) sed -n '2,10p' "$0"; exit 1 ;;
esac
echo
