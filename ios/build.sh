#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
test -f ../prototype/dist/大世记.html || (cd ../prototype && npm run build)
cp ../prototype/dist/大世记.html DaysJi/index.html
cp ../mobile/icon.png DaysJi/Assets.xcassets/AppIcon.appiconset/
xcodegen generate
xcodebuild -project DaysJi.xcodeproj -scheme DaysJi -configuration Debug -derivedDataPath build "$@" build
