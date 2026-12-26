#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
page=../prototype/dist/大世记.html
if [[ ! -f "$page" ]]; then
    echo "缺少已构建的前端页面 $page" >&2
    exit 1
fi
packaged_page=$(mktemp)
trap 'rm -f "$packaged_page"' EXIT
perl -0777 -pe '
  my $policy = "default-src \x27none\x27; script-src \x27unsafe-inline\x27; style-src \x27unsafe-inline\x27; img-src data: blob:; font-src data:; base-uri \x27none\x27; form-action \x27none\x27";
  s{(<head\b[^>]*>)}{$1<meta http-equiv="Content-Security-Policy" content="$policy">}i
    or die "Missing HTML head\n";
' "$page" > "$packaged_page"
cmp -s "$packaged_page" DaysJi/index.html || cp "$packaged_page" DaysJi/index.html
for icon in icon.png icon-dark.png; do
    cmp -s "../mobile/$icon" "DaysJi/Assets.xcassets/AppIcon.appiconset/$icon" ||
        cp "../mobile/$icon" DaysJi/Assets.xcassets/AppIcon.appiconset/
done
xcodegen generate
builder=(xcodebuild)
if [[ " $* " == *" -allowProvisioningUpdates "* && "${DAYSJI_REFRESH_PROFILE:-1}" != 0 ]]; then
    builder=(python3 refresh_profile.py xcodebuild)
fi
"${builder[@]}" -project DaysJi.xcodeproj -scheme DaysJi -configuration Debug -derivedDataPath build \
    "$@" "DAYSJI_API_URL=${DAYSJI_API_URL-}" build
