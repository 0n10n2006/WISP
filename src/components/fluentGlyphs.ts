import type { IconName } from "./Icon";

// Segoe Fluent Icons (and Segoe MDL2 Assets compatible) PUA codepoints.
// Icons without an unambiguous match fall back to the inline SVG paths in Icon.tsx.
export const FLUENT_GLYPHS: Partial<Record<IconName, string>> = {
  send: "\uE724", // Send
  stop: "\uE71A", // Stop
  copy: "\uE8C8", // Copy
  check: "\uE73E", // CheckMark
  close: "\uE711", // Cancel
  minimize: "\uE921", // ChromeMinimize
  settings: "\uE713", // Settings
  retry: "\uE72C", // Refresh
  warning: "\uE7BA", // Warning
  error: "\uE783", // Error
  mic: "\uE720", // Microphone
  screen: "\uF7ED", // ScreenClip
  clipboard: "\uE77F", // Paste
  "eye-off": "\uED1A", // Hide
  trash: "\uE74D", // Delete
  external: "\uE8A7", // OpenInNewWindow
  key: "\uE8D7", // Permissions
  info: "\uE946", // Info
  plus: "\uE710", // Add
  "chevron-right": "\uE76C", // ChevronRight
  pin: "\uE718", // Pin
  talk: "\uE90A", // Comment
  globe: "\uE774", // Globe
  sun: "\uE706", // Brightness
  moon: "\uE708", // QuietHours
  wifi: "\uE701", // Wifi
  bluetooth: "\uE702", // Bluetooth
  volume: "\uE767", // Volume
  mute: "\uE74F", // Mute
  play: "\uE768", // Play
  pause: "\uE769", // Pause
  next: "\uE893", // Next
  prev: "\uE892", // Previous
  grid: "\uE80A", // ViewAll
  bot: "\uE99A", // Robot
  image: "\uEB9F", // Photo2
  power: "\uE7E8", // PowerButton
  lock: "\uE72E", // Lock
  restart: "\uE72C", // Refresh
  star: "\uE734", // FavoriteStar
  link: "\uE71B", // Link
  calendar: "\uE787", // Calendar
  timer: "\uE916", // Stopwatch
  search: "\uE721", // Search
  "chevron-up": "\uE70E", // ChevronUp
  "chevron-down": "\uE70D", // ChevronDown
  folder: "\uE8B7", // Folder
  file: "\uE8A5", // Document
  today: "\uE8BF", // CalendarDay
  logout: "\uF3B1", // SignOut
  cloud: "\uE753", // Cloud
  bell: "\uEA8F", // Ringer
  layers: "\uE81E", // MapLayers
  desktop: "\uE7F4", // TVMonitor
  shuffle: "\uE8B1", // Shuffle
  gauge: "\uEC4A", // SpeedHigh
  "mic-off": "\uEC54", // MicOff
  brightness: "\uE706", // Brightness
  headphones: "\uE7F6", // Headphone
};
