export type ThemePreference = 'auto' | 'light' | 'dark';

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'auto' || value === 'light' || value === 'dark';
}
