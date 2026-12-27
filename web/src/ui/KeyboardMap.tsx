import { For, onCleanup, onMount } from "solid-js";
import { Portal } from "solid-js/web";
import { lightboxBindings, peekFlipBinding } from "./lightbox-keys";
import { keepTabInside } from "./sheet-focus";

const groups = [
  {
    title: "Peek",
    bindings: [...lightboxBindings, peekFlipBinding],
  },
  {
    title: "Video",
    bindings: [
      ["o", "Flip the video Peek to its reader"],
      [
        "Space",
        "Pause / resume the video Peek · the reader's video while it's in view",
      ],
      ["d", "Expand the Dock"],
      ["Shift+D", "Close the Dock"],
    ],
  },
  {
    title: "Navigation",
    bindings: [
      ["h / ← · l / →", "Previous / next cell"],
      ["j / ↓ · k / ↑", "Next / previous row"],
      ["Enter / o", "Open cell in reader"],
      ["e", "Show / hide a Story's other Headlines"],
      ["n / j · p / k", "Next / previous Item in reader"],
      ["Space / PageDown", "Page down"],
      ["Shift+Space / PageUp", "Page up"],
      ["Home / g → g", "Return to top"],
      ["End / Shift+G", "Go to caught-up card"],
    ],
  },
  {
    title: "Views",
    bindings: [
      ["g → u", "Toggle unread only"],
      ["g → t", "Set the Window to Today"],
      ["g → y", "Set the Window to Yesterday"],
      ["g → a", "Set the Window to All"],
      ["g → r", "Open Archive"],
      ["g → s", "Open / close Feeds & settings"],
      ["a", "Toggle unread only"],
      ["Shift+A", "Toggle Archive"],
      ["t", "Toggle Front Page / Latest"],
    ],
  },
  {
    title: "Item actions",
    bindings: [
      ["+ / .", "Boost / undo boost"],
      ["− / ,", "Bury / undo bury"],
      ["f", "Keep / unkeep"],
      ["Shift+K", "Keep / unkeep in reader"],
      ["m", "Toggle read for the Item or Story (grid)"],
      ["Shift+F10 / Menu", "More actions for the Item or Story (grid)"],
      ["Shift+M", "Mark read from here on Front Page; below here in Latest"],
      [
        "u",
        "Undo the Unkeep or grid clear the Undo toast shows, else the last read batch",
      ],
      ["c", "Copy or share original"],
      ["s", "Send (set up in Feeds & settings)"],
      ["v", "Open original"],
      ["i", "Toggle Peek in grid · Play in reader"],
      ["r", "Similar Items"],
    ],
  },
  {
    title: "General",
    bindings: [
      ["/", "Search"],
      ["#", "Scope to a tag or feed"],
      ["Escape", "Close reader or Overlay, or show all feeds"],
      ["Opening key", "Close overlay (Escape only when it holds a text input)"],
      ["?", "Open / close keyboard help"],
    ],
  },
];

export function KeyboardMap(props: {
  onClose(): void;
  characterShortcuts: boolean;
  onCharacterShortcuts(enabled: boolean): void;
}) {
  let dialog!: HTMLElement;
  let closeButton!: HTMLButtonElement;
  onMount(() => {
    const previous = document.activeElement;
    closeButton.focus();
    onCleanup(() => {
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus();
    });
  });
  let backdropPressed = false;
  // Mounted on <body>, as the sheets are, so help stays outside an inert app
  // shell, and its layer sits over every action sheet (#208).
  return (
    <Portal>
      <div
        class="modal-backdrop"
        role="presentation"
        onPointerDown={(event) => {
          backdropPressed = event.target === event.currentTarget;
        }}
        // A press and release outside the card closes help only; closing on
        // the press would hand the rest of the click to the sheet under it.
        // A native listener, so iOS treats the layer as clickable.
        on:click={(event) => {
          if (backdropPressed && event.target === event.currentTarget)
            props.onClose();
          backdropPressed = false;
        }}
      >
        <section
          ref={dialog}
          class="keys-card"
          onKeyDown={(event) => {
            if (event.isComposing) return;
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              props.onClose();
            } else keepTabInside(dialog, event);
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="keys-title"
        >
          <header>
            <h2 id="keys-title">Keyboard</h2>
            <button ref={closeButton} type="button" onClick={props.onClose}>
              Close · Esc
            </button>
          </header>
          <p class="keys-note">
            Press sequences one key at a time: g → t means g, then t. Shortcuts
            pause while typing. Reader keys are suspended while a Peek is open.
          </p>
          <label class="keys-preference">
            <input
              type="checkbox"
              checked={props.characterShortcuts}
              onChange={(event) =>
                props.onCharacterShortcuts(event.currentTarget.checked)
              }
            />
            Letter and symbol shortcuts
          </label>
          <div class="key-groups">
            <For each={groups}>
              {(group) => (
                <section aria-label={group.title}>
                  <h3>{group.title}</h3>
                  <div class="key-grid">
                    <For each={group.bindings}>
                      {([key, label]) => (
                        <div class="key-row">
                          <kbd>{key}</kbd>
                          <span>{label}</span>
                        </div>
                      )}
                    </For>
                  </div>
                </section>
              )}
            </For>
          </div>
        </section>
      </div>
    </Portal>
  );
}
