#!/bin/sh
# Start a dedicated Chrome instance with CDP for ChatGPT exporting, or reuse
# the one already listening on CDP_PORT.
#
# Uses a separate profile (~/.chrome-chatgpt-test) so your ChatGPT login stays
# saved independently of your daily browser and without conflicting extensions.
#
# Env: CDP_PORT (9222), CHROME_PROFILE (~/.chrome-chatgpt-test), CHROME_BIN

set -e

PORT="${CDP_PORT:-9222}"
PROFILE="${CHROME_PROFILE:-$HOME/.chrome-chatgpt-test}"

find_chrome() {
    case "$(uname -s)" in
        Darwin)
            echo "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
            ;;
        MINGW* | MSYS* | CYGWIN*)
            for dir in "${PROGRAMFILES:-C:/Program Files}" "C:/Program Files (x86)" "$LOCALAPPDATA"; do
                if [ -n "$dir" ] && [ -f "$dir/Google/Chrome/Application/chrome.exe" ]; then
                    echo "$dir/Google/Chrome/Application/chrome.exe"
                    return
                fi
            done
            ;;
        *)
            for bin in google-chrome google-chrome-stable chromium chromium-browser; do
                if command -v "$bin" >/dev/null 2>&1; then
                    command -v "$bin"
                    return
                fi
            done
            ;;
    esac
}

ensure_chatgpt_tab() {
    if ! curl -sf "http://127.0.0.1:$PORT/json/list" | grep -q 'chatgpt\.com'; then
        curl -sf -X PUT "http://127.0.0.1:$PORT/json/new?https://chatgpt.com/" >/dev/null || true
    fi
}

if curl -sf "http://127.0.0.1:$PORT/json/version" >/dev/null 2>&1; then
    ensure_chatgpt_tab
    echo "already running on :$PORT"
    exit 0
fi

# Chrome on Windows needs a native path, not /c/Users/...
if command -v cygpath >/dev/null 2>&1; then
    PROFILE="$(cygpath -w "$PROFILE")"
fi

if [ "$(uname -s)" = "Darwin" ] && [ -z "$CHROME_BIN" ] && [ -d "/Applications/Google Chrome.app" ]; then
    # Launch via macOS LaunchServices so Chrome survives agent shell teardown.
    open -na "Google Chrome" --args \
        --remote-debugging-port="$PORT" \
        --user-data-dir="$PROFILE" \
        --no-first-run \
        --no-default-browser-check \
        --disable-features=CalculateNativeWinOcclusion \
        --disable-backgrounding-occluded-windows \
        "https://chatgpt.com"
else
    CHROME="${CHROME_BIN:-$(find_chrome)}"
    if [ -z "$CHROME" ]; then
        echo "Chrome not found. Set CHROME_BIN." >&2
        exit 1
    fi
    nohup "$CHROME" \
        --remote-debugging-port="$PORT" \
        --user-data-dir="$PROFILE" \
        --no-first-run \
        --no-default-browser-check \
        --disable-features=CalculateNativeWinOcclusion \
        --disable-backgrounding-occluded-windows \
        "https://chatgpt.com" >/dev/null 2>&1 &
fi

for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    sleep 1
    if curl -sf "http://127.0.0.1:$PORT/json/version" >/dev/null 2>&1; then
        sleep 1
        ensure_chatgpt_tab
        echo "started on :$PORT"
        exit 0
    fi
done

echo "failed to start Chrome on :$PORT" >&2
exit 1
