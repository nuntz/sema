import { describe, expect, it } from "vitest";
import { compactHeaderMaxWidth } from "../viewport";
import { fitHeaderRow, type HeaderRowWidths } from "./header-fit";

// A desktop row whose parts sum to 800px with the Scope's name whole: 400 that
// never leaves, 200 of order, Window and Unread, a 100px name with a 40px
// floor, and 30, 30 and 40 for the theme toggle, Archive and Feeds & settings.
// More takes 30 once anything has moved into it.
const row = (changes: Partial<HeaderRowWidths> = {}): HeaderRowWidths => ({
  viewport: 1280,
  row: 800,
  fixed: 400,
  searchOpen: false,
  segments: 200,
  name: { whole: 100, floor: 40 },
  theme: 30,
  archive: 30,
  settings: 40,
  more: 30,
  ...changes,
});

describe("fitHeaderRow", () => {
  it("leaves the row whole when everything fits", () => {
    expect(fitHeaderRow(row())).toEqual({
      segmentsOut: false,
      moved: [],
      nameWidth: 100,
    });
  });

  it("shrinks the Scope's name first, down to its floor", () => {
    expect(fitHeaderRow(row({ row: 799 })).nameWidth).toBe(99);
    expect(fitHeaderRow(row({ row: 740 }))).toEqual({
      segmentsOut: false,
      moved: [],
      nameWidth: 40,
    });
  });

  it("moves the theme toggle into More once the name is at its floor", () => {
    // A pixel short at the floor: the theme frees 30, More takes nothing here.
    expect(fitHeaderRow(row({ row: 739, more: 0 }))).toEqual({
      segmentsOut: false,
      moved: ["theme"],
      nameWidth: 69,
    });
  });

  it("counts More's own width once something has moved into it", () => {
    // The theme's 30 pays only for More's 30, so Archive goes too.
    expect(fitHeaderRow(row({ row: 739 }))).toEqual({
      segmentsOut: false,
      moved: ["theme", "archive"],
      nameWidth: 69,
    });
  });

  it("moves the theme, then Archive, then Feeds & settings", () => {
    expect(fitHeaderRow(row({ row: 710 })).moved).toEqual(["theme", "archive"]);
    expect(fitHeaderRow(row({ row: 709 })).moved).toEqual([
      "theme",
      "archive",
      "settings",
    ]);
    expect(fitHeaderRow(row({ row: 709 })).nameWidth).toBe(79);
  });

  it("gives the name the room a move frees, up to its whole width", () => {
    expect(fitHeaderRow(row({ theme: 200 }))).toEqual({
      segmentsOut: false,
      moved: ["theme"],
      nameWidth: 100,
    });
  });

  it("keeps the name at its floor when nothing is left to move", () => {
    expect(fitHeaderRow(row({ row: 600 }))).toEqual({
      segmentsOut: false,
      moved: ["theme", "archive", "settings"],
      nameWidth: 40,
    });
  });

  it("never takes Search, More or the Scope control out of the row", () => {
    // However short the row, only the three movable controls go into More,
    // and the Scope keeps its floor.
    expect(fitHeaderRow(row({ row: 0, searchOpen: true }))).toEqual({
      segmentsOut: true,
      moved: ["theme", "archive", "settings"],
      nameWidth: 40,
    });
  });

  it("doesn't cut a name shorter than its floor", () => {
    // A 30px name under a 40px floor shows whole, so the icons move instead.
    expect(
      fitHeaderRow(row({ row: 729, name: { whole: 30, floor: 40 } })),
    ).toEqual({
      segmentsOut: false,
      moved: ["theme", "archive"],
      nameWidth: 30,
    });
  });

  it("moves icons with no Scope set as soon as the row runs short", () => {
    expect(fitHeaderRow(row({ row: 700, name: undefined }))).toEqual({
      segmentsOut: false,
      moved: [],
      nameWidth: undefined,
    });
    expect(fitHeaderRow(row({ row: 699, name: undefined })).moved).toEqual([
      "theme",
      "archive",
    ]);
  });

  describe("while Search is open", () => {
    it("takes order, Window and Unread out before the name shrinks", () => {
      expect(fitHeaderRow(row({ searchOpen: true })).segmentsOut).toBe(false);
      expect(fitHeaderRow(row({ row: 799, searchOpen: true }))).toEqual({
        segmentsOut: true,
        moved: [],
        nameWidth: 100,
      });
    });

    it("then shrinks the name and moves icons as when it's closed", () => {
      expect(fitHeaderRow(row({ row: 539, searchOpen: true }))).toEqual({
        segmentsOut: true,
        moved: ["theme", "archive"],
        nameWidth: 69,
      });
    });

    it("takes no segments step for a row without segments, such as the Archive's", () => {
      expect(
        fitHeaderRow(row({ row: 599, segments: 0, searchOpen: true })),
      ).toEqual({
        segmentsOut: false,
        moved: [],
        nameWidth: 99,
      });
    });

    it("keeps the segments step to 860px and wider", () => {
      const at = (viewport: number) =>
        fitHeaderRow(row({ viewport, row: 799, searchOpen: true }));
      expect(at(compactHeaderMaxWidth)).toMatchObject({
        segmentsOut: true,
        nameWidth: 100,
      });
      expect(at(compactHeaderMaxWidth - 1)).toEqual({
        segmentsOut: false,
        moved: [],
        nameWidth: 99,
      });
    });
  });
});
