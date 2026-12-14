#!/bin/sh
# Takes every screenshot of the README and the gallery preview, from a freshly staged demo (reset.sh,
# start.sh, stage.sh). Files open through the Files panel, as a click would, so its tree follows them.
set -e
here=$(cd "$(dirname "$0")" && pwd)
repo=$(dirname "$here")
demo="${HERDR_DEMO_HOME:-$HOME/.herdr-demo}"
api="$demo/Documents/code/work/orvane-api"
export HERDR_APP_HOME="$demo/.config/herdr-app"

# The id of the tab named $2 in the space named $1.
tab() {
  herdr-app ls | python3 -c 'import json, sys
for s in json.load(sys.stdin)["spaces"]:
    for t in s["tabs"]:
        if s["name"] == sys.argv[1] and t["name"] == sys.argv[2]: print(t["id"])' "$1" "$2"
}
show() { herdr-app do tab.select "{\"id\":\"$(tab "$1" "$2")\"}" > /dev/null; }
open() { herdr-app do "hexxt-files.open:{\"path\":\"$api/$1\",\"root\":\"$api\"$2}" > /dev/null; sleep 2; }
do_() { herdr-app do "$@" > /dev/null; }
# A scene of the sidebar sky's tour (hexxt-sidebar/skyview.js TOUR): a different time and weather per shot.
# 0 clear noon, 4 clear dusk, 7 partly sunset, 10 cloudy sunset, 14 fog night, 15 rain noon,
# 20 storm night, 22 snow sunset.
sky() { do_ "hexxt-sidebar.sky-go-$1"; sleep 2; }

# Two files open, so the tree shows src/routes and test expanded with their Git colours.
open test/refunds.test.js
open src/routes/orders.js

# The agent at work, every panel showing.
show orvane-api 1
sky 0
sh "$here/shoot.sh" overview 4

# Code search (⌃⌥F), with a typo in the query.
do_ "hexxt-files.code:refnd order"
sky 10
sh "$here/shoot.sh" code-search 3
do_ overlay.close

show orvane-api README.md
sky 7
sh "$here/shoot.sh" markdown 3

# The code tab with its change strip and blame, beside Changes and the branch graph; the other panels
# hidden so Changes has the height.
do_ hexxt-tabs.panel-accounts
do_ hexxt-tabs.panel-meals
open src/routes/orders.js ',"line":24'
do_ hexxt-files.mode-changes
sky 15
sh "$here/shoot.sh" changes 3

# The side-by-side diff, with the sidebar folded to its rail to give the code room.
do_ hexxt-files.mode-files
open src/routes/orders.js ',"diff":"src/routes/orders.js"'
do_ hexxt-tabs.sidebar
sh "$here/shoot.sh" diff 3
do_ hexxt-tabs.sidebar
do_ hexxt-tabs.close

# The repainted meadow's diff, as a swipe between the two versions.
open public/meadow.png ',"diff":"public/meadow.png"'
do_ viewer.image-swipe
sky 14
# The first comparison compiles the Swift helper, and new pictures paint late.
sh "$here/shoot.sh" image-diff 30
do_ hexxt-tabs.close

do_ hexxt-tabs.panel-accounts
do_ hexxt-tabs.panel-meals

# Looking at the blocked agent also dismisses its notification.
show orvane-web 1
sky 22
sh "$here/shoot.sh" needs-you 3

do_ mod.open '{"name":"hexxt-settings"}'
sky 20
sh "$here/shoot.sh" settings 5
do_ overlay.close
do_ hexxt-sidebar.sky-stop

# The gallery preview and Settings' layout picture are the overview.
cp "$repo/screenshots/overview.png" "$repo/herdr-code/preview.png"
sips -Z 640 "$repo/herdr-code/preview.png" --out "$repo/herdr-code/layouts/herdr-code.png" > /dev/null
