import type { Locator, Page } from "@playwright/test";
import type { VideoFailure } from "../src/youtube-player";

/**
 * Append every state the player reports from now on to its `data-state-log`,
 * in order. `data-state` lags the command that changes it, so right after a
 * key it can't show whether the key sent one; replies come in order, so a
 * command the key sent logs its state before a later command's. The stub
 * reports unstarted (-1, no data-state) until the app's autoplay, so once
 * data-state first reads "1" no startup reply is still on its way.
 */
export async function logPlayerStates(player: Locator) {
  await player.evaluate((iframe: HTMLIFrameElement) => {
    new MutationObserver(() => {
      const log = iframe.dataset.stateLog;
      iframe.dataset.stateLog = `${log ? `${log},` : ""}${iframe.dataset.state}`;
    }).observe(iframe, { attributeFilter: ["data-state"] });
  });
}

/**
 * Post the player a seek from the page's window, the one the app posts its
 * commands from. One window's messages reach the frame in order, so the seek's
 * buffering (3) logs after the reply to every command the app sent before it.
 */
export async function seekPlayer(player: Locator, seconds: number) {
  await player.evaluate((iframe: HTMLIFrameElement, seconds) => {
    iframe.contentWindow?.postMessage(
      JSON.stringify({
        event: "command",
        func: "seekTo",
        args: [seconds, true],
      }),
      new URL(iframe.src).origin,
    );
  }, seconds);
}

/**
 * Serve the player protocol from its real cross-origin iframe boundary.
 * Playing is reported 400ms after the app's playVideo, as a real player
 * buffers first, so a test that acts before its player plays, such as Escape
 * on a Peek that can only Dock a live video, fails on every run rather than
 * on a busy CI runner (#68). A pause, from the app or the player's own Pause,
 * cancels a play still pending, as a real player stays paused, so a test that
 * pauses right after opening its player doesn't see it start playing 400ms
 * later. `failure` names the VideoFailure the player causes: "refused"
 * refuses the embed (onError 150), and "timeout" never answers, as a player
 * YouTube doesn't serve; "offline" is the context's, not the player's.
 * `controls` adds Seek, Pause and Mute buttons inside the player.
 * `advancing` moves `currentTime` on in real time while playing, reported
 * every 250ms as a real player does; without it the player holds still at
 * its start, 87s by default.
 */
export async function stubYouTube(
  page: Page,
  {
    failure,
    controls = false,
    advancing = false,
  }: {
    failure?: Exclude<VideoFailure, "offline">;
    controls?: boolean;
    advancing?: boolean;
  } = {},
) {
  await page.route("https://www.youtube-nocookie.com/embed/*", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `${controls ? '<button onclick="seek()">Seek</button><button onclick="pause()">Pause</button><button>Mute</button>' : ""}<script>
      const params = new URLSearchParams(location.search);
      const origin = params.get('origin');
      let seconds = Number(params.get('start')) || 87;
      const send = message => parent.postMessage(JSON.stringify(message), origin);
      let ticker;
      const state = playerState => {
        clearInterval(ticker);
        if (${advancing} && playerState === 1)
          ticker = setInterval(() => { seconds += 0.25; send({event:'infoDelivery', info:{currentTime:seconds}}); }, 250);
        send({event:'infoDelivery', info:{playerState, currentTime:seconds}});
      };
      let plays = [];
      const play = delay => plays.push(setTimeout(() => state(1), delay));
      const pause = () => { plays.forEach(clearTimeout); plays = []; state(2); };
      const seek = () => { state(3); play(20); };
      addEventListener('message', event => {
        if (event.source !== parent || event.origin !== origin) return;
        let message; try { message = JSON.parse(event.data); } catch { return; }
        if (message.event === 'listening') {
          if (${failure === "timeout"}) return;
          if (${failure === "refused"}) send({event:'onError', info:150});
          else { send({event:'onReady'}); state(-1); }
        } else if (message.event === 'command') {
          if (message.func === 'playVideo') play(400);
          if (message.func === 'pauseVideo') pause();
          if (message.func === 'seekTo') { seconds = message.args[0]; seek(); }
        }
      });
    </script>`,
    }),
  );
}
