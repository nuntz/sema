import { createSignal, Show, useContext } from "solid-js";
import { connectorKind } from "../reddit-item";
import { ImageLoadingEnabledContext } from "./image-loading";
import { badgeInitials } from "./source-badge";

export type BadgeSize = 12 | 16 | 20 | 22 | 28 | 32 | 36;

export function SourceBadge(props: {
  connector?: string;
  imageURL?: string;
  title?: string;
  size: BadgeSize;
  class?: string;
}) {
  const imagesEnabled = useContext(ImageLoadingEnabledContext);
  const [failed, setFailed] = createSignal(false);
  const connector = () => connectorKind(props.connector);
  const channel = () => connector() === "youtube";
  const reddit = () => connector() === "reddit";
  const initials = () =>
    badgeInitials(props.title, reddit() ? "reddit" : undefined);
  const showImage = () =>
    Boolean(props.imageURL) &&
    !failed() &&
    (channel() || reddit() || props.size <= 22);

  return (
    <span
      class={`source-badge badge-${props.size} ${channel() ? "channel" : "site"} ${props.class ?? ""}`}
      aria-hidden="true"
    >
      <Show
        when={showImage()}
        fallback={<span class="source-badge-fallback">{initials()}</span>}
      >
        <img
          src={imagesEnabled ? props.imageURL : undefined}
          alt=""
          onError={() => setFailed(true)}
        />
      </Show>
    </span>
  );
}
