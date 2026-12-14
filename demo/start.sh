#!/bin/sh
# Opens a second, throwaway Herdr window for screenshots: its own home folder (~/.herdr-demo, or
# $HERDR_DEMO_HOME), its own herdr-core session, made-up projects, agents, accounts and meals. Your
# real window, spaces and terminals are never touched. Stop it with demo/stop.sh; delete the
# folder to start over. Keep its path short: Herdr's sockets live inside it.
set -e

here=$(cd "$(dirname "$0")" && pwd)
repo=$(dirname "$here")
demo="${HERDR_DEMO_HOME:-$HOME/.herdr-demo}"
app="$demo/.config/herdr-app"

mkdir -p "$app/data/hexxt-tabs" "$demo/.local/bin" "$demo/.local/share" "$demo/.config/meal-tracker"

# The layout from this repo, installed as a person would.
rsync -a --delete "$repo/herdr-code/mods/" "$app/mods/"
rsync -a "$repo/herdr-code/layouts/" "$app/layouts/"
rsync -a "$repo/herdr-code/themes/" "$app/themes/"
cp "$repo/herdr-code/keys.json" "$repo/herdr-code/programs.json" "$app/"
cp "$here/fake/settings.json" "$app/settings.json"
cp "$here/fake/window.json" "$app/window.json"
[ -f "$app/shared.json" ] || cp "$here/fake/shared.json" "$app/shared.json"
# Skips the "Updated to …" note: this version's notes count as seen.
version=$(/Applications/Herdr.app/Contents/MacOS/Herdr --version | awk '{print $NF}')
printf '{"last_run":"%s","presented":[]}\n' "$version" > "$app/update-notes.json"
[ -f "$app/data/hexxt-tabs/store.json" ] || cp "$here/fake/hexxt-tabs-store.json" "$app/data/hexxt-tabs/store.json"

# Stand-ins for the tools the side panels read.
cp "$here/fake/ccswap" "$demo/.local/bin/ccswap"
cp "$here/fake/meal-tracker.json" "$demo/.config/meal-tracker/api.json"
chmod +x "$demo/.local/bin/ccswap"

# The same herdr-core as the real home, in its own session.
ln -sfn "$HOME/.local/share/herdr-core" "$demo/.local/share/herdr-core"
ln -sfn "$(command -v hc)" "$demo/.local/bin/hc"
cp "$here/fake/zshrc" "$demo/.zshrc"
touch "$demo/.hushlogin"

sh "$here/seed.sh" "$demo"

# Made-up nutrition data for the Nutrition panel.
if ! curl -s -o /dev/null http://127.0.0.1:47613/api/days; then
  nohup python3 "$here/fake/meal_api.py" > "$demo/meal-api.log" 2>&1 &
fi

HOME="$demo" HC_SESSION=herdr-demo HERDR_APP_NO_UPDATE=1 HERDR_TELEMETRY=0 HERDR_APP_NO_SOUND=1 \
  PATH="$here/fake/bin:$demo/.local/bin:$PATH" \
  nohup /Applications/Herdr.app/Contents/MacOS/Herdr > "$demo/herdr.log" 2>&1 &
echo $! > "$demo/herdr.pid"

echo "Demo window starting. Then: sh $here/stage.sh"
