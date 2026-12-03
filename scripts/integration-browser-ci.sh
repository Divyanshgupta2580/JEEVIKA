#!/usr/bin/env bash
set -uo pipefail

# Each clinical spec gets fresh state so synthetic traffic cannot fill login
# limits or change the starting inventory, patient history or financial totals.
status=0
for file in tests/integration-browser/*.spec.ts; do
  grant=''
  clinical=0
  case "$file" in
    */phase4.spec.ts|*/remediation1.spec.ts) grant='demo/admin' ;;
    */r07-workflows.spec.ts) grant='other-org/admin' ;;
    */workflow.spec.ts) clinical=1 ;;
  esac
  PLATFORM_SUPER_ADMINS="$grant" ORGANIZATION_OWNERS='' REUSE_SERVER=0 \
    INTEGRATION_E2E_CLINICAL="$clinical" npm run integration:e2e -- "$file" --workers=1 || status=1
done
exit "$status"
