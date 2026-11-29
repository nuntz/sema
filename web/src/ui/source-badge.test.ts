import { describe, expect, it } from "vitest";
import { badgeInitials } from "./source-badge";

describe("badge initials", () => {
  it("takes the first letter of the first two words", () => {
    expect(badgeInitials("Daily Example Weekly")).toBe("DE");
    expect(badgeInitials("Daily Example Weekly", "youtube")).toBe("DE");
    expect(badgeInitials("  daily  ")).toBe("D");
    expect(badgeInitials(undefined)).toBe("F");
    expect(badgeInitials("   ")).toBe("F");
  });

  it("keeps whole characters, never half an emoji", () => {
    expect(badgeInitials("🦀 Rust Weekly")).toBe("🦀R");
    expect(badgeInitials("🇫🇷 Le Monde")).toBe("🇫🇷L");
    expect(badgeInitials("👩‍💻 Dev Notes")).toBe("👩‍💻D");
    expect(badgeInitials("👍🏽 Good News")).toBe("👍🏽G");
    expect(badgeInitials("école Daily")).toBe("ÉD");
  });

  it("names a subreddit by its first character", () => {
    expect(badgeInitials("r/Rust", "reddit")).toBe("r/r");
    expect(badgeInitials("🦀rust", "reddit")).toBe("r/🦀");
    expect(badgeInitials(undefined, "reddit")).toBe("r/r");
  });
});
