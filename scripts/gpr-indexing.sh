#!/usr/bin/env bash
# Keeps search engines away from every host of the Germany Pension Refund
# site but the public one. Used by .github/workflows/deploy-production.yml:
#
#   gpr-indexing.sh config   before the deploy: refuses GPR_ALLOW_INDEXING=true
#                            while GPR_HOST is not the public host
#   gpr-indexing.sh smoke    after the deploy: the site is hidden, or open,
#                            as the setting says; up to 5 tries, because an
#                            answer can be slow or still cached
#
# Reads GPR_HOST, GPR_ALLOW_INDEXING and, for smoke, CURL_GPR (curl options
# that reach the site before its DNS record exists).
set -uo pipefail

# The address of every canonical link and of the sitemap (SITE_URL in
# apps/gpr/content/registries/links.ts).
PUBLIC_HOST=www.germanypensionrefund.com

allowed=${GPR_ALLOW_INDEXING:-}
fail=0

check() {
  if [ "$2" = "$3" ]; then
    echo "ok   $1 ($2)"
  else
    echo "::error::$1: expected $3, got $2"
    fail=1
  fi
}

TRIES=5
WAIT_SECONDS=15

yes_no() { if grep -qi "$2" <<<"$1"; then echo yes; else echo no; fi; }

# One look at the live site; sets fail.
look() {
  local site="https://$GPR_HOST" headers robots sitemap hidden open
  fail=0
  # CURL_GPR holds several options, so it is not quoted.
  get() { curl -sS --fail --max-time 20 ${CURL_GPR:-} "$@"; }
  if ! headers=$(get -o /dev/null -D - "$site/") ||
    ! robots=$(get "$site/robots.txt") ||
    ! sitemap=$(get "$site/sitemap.xml"); then
    echo "::error::Could not read $site/, /robots.txt and /sitemap.xml"
    fail=1
    return
  fi
  if [ "$allowed" = true ]; then hidden=no open=yes; else hidden=yes open=no; fi
  check "GPR site sends noindex" \
    "$(yes_no "$headers" '^x-robots-tag:.*noindex')" "$hidden"
  check "GPR robots.txt closes the whole site" \
    "$(yes_no "$robots" '^disallow: /[[:space:]]*$')" "$hidden"
  check "GPR sitemap lists pages" \
    "$(yes_no "$sitemap" "<loc>https://$PUBLIC_HOST/")" "$open"
}

case "${1:-}" in
  config)
    if [ "$allowed" = true ] && [ "$GPR_HOST" != "$PUBLIC_HOST" ]; then
      echo "::error::GPR_ALLOW_INDEXING is true but the site runs on $GPR_HOST. Search engines may only list $PUBLIC_HOST: set GPR_DOMAIN=$PUBLIC_HOST, or remove GPR_ALLOW_INDEXING"
      fail=1
    elif [ "$allowed" != true ] && [ "$GPR_HOST" = "$PUBLIC_HOST" ]; then
      echo "::warning::The site runs on $PUBLIC_HOST but GPR_ALLOW_INDEXING is not true: search engines are told to drop it"
    fi
    ;;
  smoke)
    for ((try = 1; try <= TRIES; try++)); do
      # Before the last try a wrong state is not an error yet.
      if [ "$try" = "$TRIES" ]; then
        look
        break
      fi
      look >/dev/null 2>&1
      if [ "$fail" = 0 ]; then
        echo "ok   GPR site is as GPR_ALLOW_INDEXING says (try $try)"
        break
      fi
      echo "Try $try of $TRIES: not as expected yet, next try in $WAIT_SECONDS seconds"
      sleep "$WAIT_SECONDS"
    done
    ;;
  *)
    echo "usage: $0 config|smoke" >&2
    exit 2
    ;;
esac
exit $fail
