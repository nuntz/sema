import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { Icon } from "../components/Icon";
import {
  createVideoPlayer,
  type PlaybackState,
  type VideoPlayer as Player,
  type VideoFailure,
} from "../youtube-player";

const failureMessage: Record<VideoFailure, string> = {
  refused: "Plays on YouTube only",
  offline: "Offline: the video can't load",
  timeout: "YouTube didn't respond",
};

export function VideoPlayer(props: {
  videoID: string;
  /** Names the player: see `PlayerOptions.title`. */
  title: string;
  start: number;
  tabbable?: boolean;
  onReady?(player: Player): void;
  onState?(state: PlaybackState | "failed"): void;
  onOriginal(): void;
}) {
  let host!: HTMLDivElement;
  const [failed, setFailed] = createSignal<VideoFailure>();
  onMount(() => {
    const player = createVideoPlayer(host, {
      videoID: props.videoID,
      title: props.title,
      start: props.start,
      tabbable: props.tabbable,
      onState: (state) => props.onState?.(state),
      onFailure: (reason) => {
        setFailed(reason);
        props.onState?.("failed");
      },
    });
    props.onReady?.(player);
    onCleanup(() => player.destroy());
  });
  return (
    <div class="video-embed">
      <div ref={host} class="video-player-host" hidden={Boolean(failed())} />
      <Show when={failed()}>
        {(reason) => (
          <div class="video-failure" role="status">
            <span>{failureMessage[reason()]}</span>
            <a
              href={`https://www.youtube.com/watch?v=${props.videoID}`}
              target="_blank"
              rel="noopener noreferrer"
              onClick={props.onOriginal}
            >
              Open on YouTube <Icon name="open-original" />
            </a>
          </div>
        )}
      </Show>
    </div>
  );
}
