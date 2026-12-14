// The few system calls that differ between macOS, Linux and WSL (where Herdr for Windows runs commands).
// Each picks whatever the machine has. Identical copies live in every mod that needs them: mods can't
// import each other's files.
import { exec } from "herdr";

const COPY = `if command -v pbcopy >/dev/null; then printf %s "$1" | pbcopy
elif [ -n "$WAYLAND_DISPLAY" ] && command -v wl-copy >/dev/null; then printf %s "$1" | wl-copy
elif command -v xclip >/dev/null; then printf %s "$1" | xclip -selection clipboard
elif command -v xsel >/dev/null; then printf %s "$1" | xsel --clipboard --input
elif command -v clip.exe >/dev/null; then printf %s "$1" | clip.exe
else echo "no clipboard tool (install wl-clipboard or xclip)" >&2; exit 1; fi`;

// $1: "open" (the default app; also URLs) or "reveal" (select it in the file manager).
const OPEN = `p=$2
if [ "$(uname)" = Darwin ]; then if [ "$1" = reveal ]; then open -R "$p"; else open "$p"; fi
elif command -v wslpath >/dev/null && command -v explorer.exe >/dev/null; then
  case $p in *://*) w=$p ;; *) w=$(wslpath -w "$p") ;; esac
  if [ "$1" = reveal ]; then explorer.exe /select,"$w"; else explorer.exe "$w"; fi; true
elif [ "$1" = reveal ] && command -v dbus-send >/dev/null && dbus-send --session --print-reply --dest=org.freedesktop.FileManager1 /org/freedesktop/FileManager1 org.freedesktop.FileManager1.ShowItems array:string:"file://$p" string:"" >/dev/null 2>&1; then true
elif [ "$1" = reveal ]; then xdg-open "$(dirname "$p")"
else xdg-open "$p"; fi`;

export const copyText = (text, options = {}) => exec("sh", ["-c", COPY, "copy", text ?? ""], options);
export const openPath = (path, options = {}) => exec("sh", ["-c", OPEN, "open", "open", path], options);
export const revealPath = (path, options = {}) => exec("sh", ["-c", OPEN, "open", "reveal", path], options);

// `stat -f <fmt>` with BSD letters (%m mtime, %Fm fractional mtime, %z size, %i inode), also on GNU stat.
const GNU = { "%m": "%Y", "%Fm": "%.9Y", "%z": "%s", "%i": "%i" };
const STAT = `f=$1; g=$2; shift 2
if stat -f %z / >/dev/null 2>&1; then stat -f "$f" "$@"; else stat -c "$g" "$@"; fi`;
export const stat = (format, paths, options = {}) =>
  exec("sh", ["-c", STAT, "stat", format, format.replace(/%Fm|%[miz]/g, m => GNU[m]), ...paths], options);

// Pixel width and height of an image file: sips on macOS, else ffprobe. Resolves to [w, h] or null.
const SIZE = `if command -v sips >/dev/null; then sips -g pixelWidth -g pixelHeight "$1" | awk '/pixel/ { printf "%s ", $2 }'
else ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=s=x:p=0 "$1" | tr x ' '; fi`;
export async function imageSize(path, options = {}) {
  const r = await exec("sh", ["-c", SIZE, "size", path], options);
  const [w, h] = r.stdout.trim().split(/\s+/).map(Number);
  return r.code === 0 && w > 0 && h > 0 ? [w, h] : null;
}

// An image as PNG, turned clockwise by 0/90/180/270: sips on macOS, else ffmpeg.
const TURN = { 0: "null", 90: "transpose=1", 180: "transpose=1,transpose=1", 270: "transpose=2" };
const PNG = `if command -v sips >/dev/null; then sips -s format png -r "$3" "$1" --out "$2" >/dev/null
else ffmpeg -v error -y -i "$1" -vf "$4" -frames:v 1 "$2"; fi`;
export const toPng = (src, dest, turn = 0, options = {}) =>
  exec("sh", ["-c", PNG, "png", src, dest, String(turn), TURN[turn] ?? "null"], { timeout: 60000, ...options });

// A PNG file onto the clipboard as a picture.
const COPY_PNG = `if command -v osascript >/dev/null; then osascript -e "set the clipboard to (read (POSIX file \\"$1\\") as «class PNGf»)"
elif [ -n "$WAYLAND_DISPLAY" ] && command -v wl-copy >/dev/null; then wl-copy --type image/png < "$1"
elif command -v xclip >/dev/null; then xclip -selection clipboard -t image/png -i "$1"
else echo "no clipboard tool for images (install wl-clipboard or xclip)" >&2; exit 1; fi`;
export const copyPng = (path, options = {}) => exec("sh", ["-c", COPY_PNG, "copy", path], options);

// Moves paths to the system trash: macOS 14+ trash, else gio, else trash-cli. Never deletes outright.
const TRASH = `if command -v trash >/dev/null; then trash "$@"
elif command -v gio >/dev/null; then gio trash -- "$@"
elif command -v trash-put >/dev/null; then trash-put -- "$@"
else echo "no trash tool (install gio or trash-cli)" >&2; exit 1; fi`;
export const trashPaths = (paths, options = {}) => exec("sh", ["-c", TRASH, "trash", ...paths], options);
