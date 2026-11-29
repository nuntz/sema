import type { ThemeController, ThemePreference } from "../theme";
import { nextThemePreference } from "../theme";
import { Icon, type IconName } from "./Icon";
import { Tooltip } from "./Tooltip";

const themeIcons = {
  system: "theme-system",
  light: "theme-light",
  dark: "theme-dark",
} as const satisfies Record<ThemePreference, IconName>;

/** The icon for a theme preference, shared by the header toggle and the
 * More sheet's theme row so the two never disagree (#111). */
export function themeToggleIcon(preference: ThemePreference): IconName {
  return themeIcons[preference];
}

export function themeToggleLabel(preference: ThemePreference): string {
  return `Theme: ${preference} — switch to ${nextThemePreference(preference)}`;
}

export function ThemeToggle(props: {
  theme: ThemeController;
  tooltipDisabled?: boolean;
}) {
  const label = () => themeToggleLabel(props.theme.preference());

  return (
    <Tooltip name={label()} disabled={props.tooltipDisabled}>
      <button
        type="button"
        class="chrome-icon header-icon-button theme-toggle"
        data-theme-choice={props.theme.preference()}
        aria-label={label()}
        onClick={props.theme.cyclePreference}
      >
        <Icon name={themeToggleIcon(props.theme.preference())} size={14} />
      </button>
    </Tooltip>
  );
}
