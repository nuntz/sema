import { type SignalValue, spokenSignal } from "./signal-feedback";

/** A cell's Open label, which speaks what its marks show: the Signal marker
 * and the unread dot are aria-hidden, a narrow feed line shows the read glyph
 * alone (#98), and the time-left marker may be compact (#95). */
export function openLabel(cell: {
  /** The title as the cell shows it. */
  title: string;
  /** Where an external Item opens. */
  host?: string;
  signal: SignalValue;
  unread?: boolean;
  /** Kept, where the cell's Kept marker or chip is aria-hidden. */
  kept?: boolean;
  read: boolean;
  /** The time-left sentence, while the Item is near Expiring. */
  expiry?: string;
}): string {
  return [
    `Open ${cell.title}${cell.host ? ` on ${cell.host}` : ""}`,
    spokenSignal(cell.signal),
    cell.kept ? ", kept" : "",
    cell.unread ? ", unread" : "",
    cell.read ? ", read" : "",
    cell.expiry ? `, ${cell.expiry}` : "",
  ].join("");
}
