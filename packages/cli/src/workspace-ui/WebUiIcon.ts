export type UiIcon =
  | "add"
  | "download"
  | "copy"
  | "retry"
  | "pending"
  | "check"
  | "effort"
  | "compose"
  | "run"
  | "steer"
  | "attachment"
  | "diffFile"
  | "layers"
  | "package"
  | "tasks"
  | "compare"
  | "schedule"
  | "diagnostics"
  | "settings"
  | "appearance"
  | "language"
  | "textSize"
  | "changes"
  | "context"
  | "removeContext"
  | "image"
  | "video"
  | "preview"
  | "album"
  | "commands"
  | "menu"
  | "sidebar"
  | "panel"
  | "back"
  | "forward"
  | "swipe"
  | "home"
  | "newWindow"
  | "compass"
  | "external"
  | "close"
  | "up"
  | "down"
  | "move"
  | "arrange"
  | "pin"
  | "edit"
  | "restore"
  | "reload"
  | "delete"
  | "archive"
  | "fork"
  | "search"
  | "folder"
  | "folderOpen"
  | "chat"
  | "shield"
  | "incognito"
  | "flask"
  | "gauge"
  | "accessibility"
  | "review"
  | "fix"
  | "explain"
  | "improve"
  | "inspect"
  | "viewport"
  | "viewportTablet"
  | "viewportMobile";

export function renderUiIcon(name: UiIcon): string {
  const contextFile =
    '<path d="M6.75 6.4A1.9 1.9 0 0 1 8.65 4.5h5.1l3.75 3.75v9.35a1.9 1.9 0 0 1-1.9 1.9h-6.95a1.9 1.9 0 0 1-1.9-1.9V6.4Z" /><path d="M13.5 4.5v2.75a1.25 1.25 0 0 0 1.25 1.25h2.75" stroke-opacity="0.48" />';
  const paths: Record<UiIcon, string> = {
    download: '<path d="M12 4v11m-4-4 4 4 4-4M5 15v3a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3"/>',
    add: '<path d="M12 5.5v13M5.5 12h13" />',
    copy:
      '<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2.25"/><path d="M15.5 8.5V6.25A2.25 2.25 0 0 0 13.25 4h-7A2.25 2.25 0 0 0 4 6.25v7a2.25 2.25 0 0 0 2.25 2.25H8.5"/>',
    retry: '<path d="M5.5 9.5a7.2 7.2 0 1 1-.3 4.5M5.5 4.5v5h5"/>',
    pending: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3.25 2"/>',
    check: '<path d="m4.5 12.5 4.8 4.8L19.5 7"/>',
    appearance:
      '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17Z" fill="currentColor" stroke="none"/>',
    language:
      '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c5 4 5 14 0 18-5-4-5-14 0-18Z"/>',
    textSize:
      '<path d="M2.75 7V5.5h12V7M8.75 5.5v13m-2.5 0h5m2.5-7V10h7.5v1.5m-3.75-1v8m-1.5 0h3"/>',
    effort:
      '<path d="M10 4.5C11 10.5 12.5 12 18.5 13c-6 1-7.5 2.5-8.5 8.5C9 15.5 7.5 14 1.5 13 7.5 12 9 10.5 10 4.5Z"/><path d="M18.5 1.5c.5 3 1 3.5 4 4-3 .5-3.5 1-4 4-.5-3-1-3.5-4-4 3-.5 3.5-1 4-4Z" fill="currentColor" stroke="none"/>',
    compose:
      '<path d="M12 5H7.25A2.25 2.25 0 0 0 5 7.25v9.5A2.25 2.25 0 0 0 7.25 19h9.5A2.25 2.25 0 0 0 19 16.75V12" stroke-opacity="0.72" /><path d="M17.85 4.45a1.55 1.55 0 0 1 2.2 2.2l-7.9 7.9-3.05.75.75-3.05 8-7.8Z" />',
    steer: '<path d="m13 4 5 5-5 5m4-5H9a4 4 0 0 0-4 4v7"/>',
    attachment:
      '<path d="m8 12 6.8-6.8a4.2 4.2 0 0 1 6 6L12 20a6 6 0 1 1-8.5-8.5l8.4-8.4m5.7 4.2-8.3 8.3a1.8 1.8 0 1 1-2.5-2.5l6-6"/>',
    run:
      '<circle cx="12" cy="12" r="9.25"/><path d="M10 8.5 15.6 12 10 15.5Z" fill="currentColor" stroke-width="1.2"/>',
    diffFile:
      '<path d="M6.5 2.5h8l5 5v12a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2Z"/><path d="M9 10h6m-3-3v6m-3 3.5h6"/>',
    layers: '<path d="m2.5 7 9.5-5 9.5 5-9.5 5ZM2.5 12l9.5 5 9.5-5M2.5 17l9.5 5 9.5-5"/>',
    package: '<path d="m12 2 9 5v10l-9 5-9-5V7Zm-9 5 9 5 9-5m-9 5v10M7.5 4.5l9 5"/>',
    tasks:
      '<rect x="4.75" y="4.5" width="14.5" height="15" rx="2.3" /><path d="m8 9.25 1.4 1.4L12 8.05" /><path d="M13.8 9.5h2.4M8.2 13.75h8M8.2 16.75h5" stroke-opacity="0.52" />',
    compare:
      '<rect x="3.5" y="4.75" width="7.25" height="14.5" rx="2" /><rect x="13.25" y="4.75" width="7.25" height="14.5" rx="2" stroke-opacity="0.72" /><path d="M5.9 9.25h2.45M5.9 12.75h2.45M15.65 9.25h2.45M15.65 12.75h1.85" stroke-opacity="0.56" />',
    schedule:
      '<circle cx="12" cy="12.75" r="7.25" stroke-opacity="0.8" /><path d="M12 9v3.75l2.55 1.5" /><path d="M9.5 3.25h5M18 5.5l1.5 1.5" stroke-opacity="0.56" />',
    diagnostics:
      '<rect x="4.5" y="5.25" width="15" height="13.5" rx="2.3" stroke-opacity="0.65" /><path d="M5.5 12h2.7l1.6-3.6 2.9 7.2 1.6-3.6h4.2" />',
    settings:
      '<circle cx="12" cy="12" r="2.75" /><path d="M10.51 4.36Q10.65 3.66 11.44 3.66L12.56 3.66Q13.35 3.66 13.49 4.36L13.69 5.37Q13.83 6.08 14.53 6.48L15.52 7.05Q16.21 7.45 16.9 7.22L17.87 6.89Q18.55 6.66 18.94 7.34L19.5 8.31Q19.9 8.99 19.36 9.47L18.59 10.15Q18.05 10.63 18.05 11.43L18.05 12.57Q18.05 13.37 18.59 13.85L19.36 14.53Q19.9 15.01 19.5 15.69L18.94 16.66Q18.55 17.34 17.87 17.11L16.9 16.78Q16.21 16.55 15.52 16.95L14.53 17.52Q13.83 17.92 13.69 18.63L13.49 19.64Q13.35 20.34 12.56 20.34L11.44 20.34Q10.65 20.34 10.51 19.64L10.31 18.63Q10.17 17.92 9.47 17.52L8.48 16.95Q7.79 16.55 7.1 16.78L6.13 17.11Q5.45 17.34 5.06 16.66L4.5 15.69Q4.1 15.01 4.64 14.53L5.41 13.85Q5.95 13.37 5.95 12.57L5.95 11.43Q5.95 10.63 5.41 10.15L4.64 9.47Q4.1 8.99 4.5 8.31L5.06 7.34Q5.45 6.66 6.13 6.89L7.1 7.22Q7.79 7.45 8.48 7.05L9.47 6.48Q10.17 6.08 10.31 5.37Z" />',
    changes:
      '<path d="M4.75 7.25h2.35M10.4 7.25h8.85M4.75 12h8.85M16.9 12h2.35M4.75 16.75h4.35M12.4 16.75h6.85" stroke-opacity="0.52" /><circle cx="8.75" cy="7.25" r="1.65" /><circle cx="15.25" cy="12" r="1.65" /><circle cx="10.75" cy="16.75" r="1.65" />',
    context: contextFile + '<path d="M9.75 13h4.5M12 10.75v4.5" />',
    removeContext: contextFile + '<path d="M9.75 13h4.5" />',
    image:
      '<rect x="4.5" y="5" width="15" height="14" rx="2.4" /><circle cx="9.25" cy="9.5" r="1.35" stroke-opacity="0.68" /><path d="m6.2 17 3.85-3.85a1 1 0 0 1 1.4 0l1.95 1.95 2.1-2.25a1 1 0 0 1 1.48.03L18.4 14.5" stroke-opacity="0.68" />',
    video:
      '<rect x="4" y="5.5" width="16" height="13" rx="2.4" /><path d="m10.25 9.25 4.75 2.75-4.75 2.75Z" fill="currentColor" stroke-width="1.2" />',
    preview:
      '<path d="M2.75 12s3.5-6 9.25-6 9.25 6 9.25 6-3.5 6-9.25 6-9.25-6-9.25-6Z" stroke-opacity="0.72" /><circle cx="12" cy="12" r="2.75" />',
    album:
      '<rect x="4" y="8.25" width="16" height="11.25" rx="2.2" /><path d="M6.75 5.75h10.5" stroke-opacity="0.56" /><path d="M9.25 3.5h5.5" stroke-opacity="0.34" />',
    commands:
      '<rect x="4.25" y="5.25" width="15.5" height="13.5" rx="2.4" /><path d="m8 10 2.25 2L8 14" /><path d="M12.5 14h3.5" stroke-opacity="0.52" />',
    menu: '<path d="M5 7.25h14M5 12h14M5 16.75h14" />',
    sidebar:
      '<rect x="3.85" y="4.85" width="16.3" height="14.3" rx="2.6" stroke-opacity="0.86" /><path d="M10.25 5.1v13.8" stroke-opacity="0.62" /><path class="sidebar-pane-lines" d="M6.4 8.75h1.5M6.4 12h1.5M6.4 15.25h1.15" stroke-width="1.35" />',
    panel:
      '<rect x="3.85" y="4.85" width="16.3" height="14.3" rx="2.6" stroke-opacity="0.86" /><path d="M13.75 5.1v13.8" stroke-opacity="0.62" /><path class="panel-pane-lines" d="M16.1 8.75h1.5M16.1 12h1.5M16.45 15.25h1.15" stroke-width="1.35" />',
    close: '<path d="m6.75 6.75 10.5 10.5M17.25 6.75 6.75 17.25" />',
    forward: '<path d="m9.5 6.25 5.75 5.75-5.75 5.75" />',
    back: '<path d="m14.5 6.25-5.75 5.75 5.75 5.75" />',
    swipe:
      '<path d="M9.5 7.5 5 12l4.5 4.5M5.5 12h13" /><path d="M15.5 8.5 19 12l-3.5 3.5" stroke-opacity="0.48" />',
    home:
      '<path d="M4.5 10.6 11.2 5a1.25 1.25 0 0 1 1.6 0l6.7 5.6" /><path d="M6.2 9.2v8.1a1.95 1.95 0 0 0 1.95 1.95h7.7a1.95 1.95 0 0 0 1.95-1.95V9.2" /><path d="M10.1 19.25v-4.15a1.9 1.9 0 0 1 3.8 0v4.15" stroke-opacity="0.46" />',
    newWindow:
      '<path d="M8.75 7.5V6.6A2 2 0 0 1 10.75 4.6h7.25a2 2 0 0 1 2 2v7.15a2 2 0 0 1-2 2h-1.75" stroke-opacity="0.56" /><rect x="4" y="7.5" width="12.25" height="11.75" rx="2.2" /><path d="M4.25 11h11.75" stroke-opacity="0.38" />',
    compass:
      '<circle cx="12" cy="12" r="7.75" /><path d="m15.1 8.9-1.85 4.35-4.35 1.85 1.85-4.35Z" />',
    external:
      '<path d="M11 5.75H7.1A2.1 2.1 0 0 0 5 7.85v9.05A2.1 2.1 0 0 0 7.1 19h9.05a2.1 2.1 0 0 0 2.1-2.1V13" stroke-opacity="0.62" /><path d="M14.25 4.75h5v5" /><path d="m11 13 8.25-8.25" />',
    up: '<path d="m7.25 14.25 4.75-4.75 4.75 4.75" />',
    down: '<path d="m7.25 9.75 4.75 4.75 4.75-4.75" />',
    archive:
      '<rect x="3.75" y="4.75" width="16.5" height="3.75" rx="1.3" /><path d="M5.25 8.5v8.45A2.05 2.05 0 0 0 7.3 19h9.4a2.05 2.05 0 0 0 2.05-2.05V8.5" /><path d="M9.6 12.6h4.8" stroke-opacity="0.48" />',
    fork:
      '<circle cx="7" cy="6.25" r="2.1" /><circle cx="7" cy="17.75" r="2.1" /><circle cx="17" cy="8.25" r="2.1" /><path d="M7 8.35v7.3M17 10.35v.4a3.2 3.2 0 0 1-3.2 3.2H7" />',
    move: '<path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>',
    arrange:
      '<rect x="3" y="3" width="10" height="7" rx="1.5"/><rect x="16" y="3" width="5" height="7" rx="1.5"/><rect x="3" y="13" width="6" height="8" rx="1.5"/><rect x="12" y="13" width="9" height="8" rx="1.5"/>',
    pin:
      '<path d="M14.8 4.7 19.3 9.2" /><path class="pin-body" d="M15.5 5.4 12.5 8.4q-2.3-.2-4.3 1.4l6 6q1.6-2 1.4-4.3l3-3" /><path d="m11.2 12.8-6 6" />',
    edit:
      '<path d="M12.5 19.25h7" stroke-opacity="0.46" /><path d="M16.25 4.25a1.85 1.85 0 0 1 2.62 2.62L8.4 17.35l-3.65.9.9-3.65L16.25 4.25Z" />',
    restore:
      '<path d="M9.1 5.75 5.35 9.5l3.75 3.75" /><path d="M5.75 9.5h8.6a4.4 4.4 0 1 1 0 8.8H10.4" />',
    reload: '<path d="M17.1 4.7v3.6h-3.6" /><path d="M17.93 14.6a6.4 6.4 0 1 1-.83-6.3" />',
    delete:
      '<path d="M5 6.5h14M9.5 6.5V5.25A1.25 1.25 0 0 1 10.75 4h2.5A1.25 1.25 0 0 1 14.5 5.25V6.5M7 6.5l.7 11.2a1.8 1.8 0 0 0 1.8 1.7h5a1.8 1.8 0 0 0 1.8-1.7l.7-11.2" /><path d="M10.25 10.25v5.25M13.75 10.25v5.25" stroke-opacity="0.48" />',
    search: '<circle cx="11" cy="11" r="6.15" /><path d="m15.4 15.4 3.85 3.85" />',
    folder:
      '<path d="M3.5 7.4A2.4 2.4 0 0 1 5.9 5h3.1c.66 0 1.28.32 1.66.86l.74 1.04H18A2.4 2.4 0 0 1 20.4 9.3v7.3A2.4 2.4 0 0 1 18 19H5.9a2.4 2.4 0 0 1-2.4-2.4V7.4Z" /><path d="M7.2 10.6h9.6" stroke-opacity="0.42" />',
    folderOpen:
      '<path d="m5.5 14.3 1.4-2.8A2 2 0 0 1 8.7 10.4h10.7a1.6 1.6 0 0 1 1.54 2.04l-1.32 4.65a2.3 2.3 0 0 1-2.21 1.71H5.2A2.2 2.2 0 0 1 3 16.6V7a2.3 2.3 0 0 1 2.3-2.3h3.2c.65 0 1.25.32 1.62.85l.74 1.15H17.2A2.3 2.3 0 0 1 19.5 9v1.4" />',
    chat:
      '<path d="M6.5 5h11A2.25 2.25 0 0 1 19.75 7.25v6.75a2.25 2.25 0 0 1-2.25 2.25H9.75L5.25 19.2v-3.1A2.1 2.1 0 0 1 4.25 14.3V7.25A2.25 2.25 0 0 1 6.5 5Z" />',
    shield:
      '<path d="M12 3 4.5 6v5.2c0 4.6 3.4 7.6 7.5 9.8 4.1-2.2 7.5-5.2 7.5-9.8V6L12 3Z"/><path d="m9 11.7 2.1 2.1 4-4.3"/>',
    incognito:
      '<path d="M3.75 10.75h16.5M6.6 10.75 8.15 6.1a1.35 1.35 0 0 1 1.28-.92h5.14a1.35 1.35 0 0 1 1.28.92l1.55 4.65"/><circle cx="8.25" cy="15.5" r="2.6"/><circle cx="15.75" cy="15.5" r="2.6"/><path d="M10.85 15.35c.7-.45 1.6-.45 2.3 0"/>',
    flask:
      '<path d="M9 3.5h6M10 4v6l-5.4 8.1A1.6 1.6 0 0 0 6 20.5h12a1.6 1.6 0 0 0 1.4-2.4L14 10V4M8 14h8"/>',
    gauge: '<path d="M4 18a9 9 0 1 1 16 0H4ZM12 14l4-5"/><circle cx="12" cy="14" r="1"/>',
    accessibility: '<circle cx="12" cy="5" r="2"/><path d="m4 9 8 1 8-1M12 10v4m-4 7 4-7 4 7"/>',
    review:
      '<circle cx="11" cy="11" r="6.15" /><path d="m15.4 15.4 3.85 3.85" /><path d="M11 8.5v5M8.5 11h5" stroke-opacity="0.62" />',
    fix:
      '<path d="M14.7 5.4a3.9 3.9 0 0 0-4.75 5.05L5.1 15.3a1.65 1.65 0 0 0 2.33 2.33l4.85-4.85a3.9 3.9 0 0 0 5.05-4.75l-2.3 2.3a1 1 0 0 1-1.41 0l-1.22-1.22a1 1 0 0 1 0-1.41l2.3-2.3Z" />',
    explain:
      '<path d="m8.75 7.25-4.5 4.75 4.5 4.75M15.25 7.25 19.75 12l-4.5 4.75" /><path d="m13.1 5.75-2.2 12.5" stroke-opacity="0.52" />',
    improve:
      '<path d="M12 4.25 13.3 8.7 17.75 10l-4.45 1.3L12 15.75 10.7 11.3 6.25 10l4.45-1.3Z" /><path d="M17.8 15.8v3.2M16.2 17.4h3.2M5.5 4.5v2.6M4.2 5.8h2.6" stroke-opacity="0.54" />',
    inspect:
      '<path d="M10.2 19.25H7A2.25 2.25 0 0 1 4.75 17V7A2.25 2.25 0 0 1 7 4.75h10A2.25 2.25 0 0 1 19.25 7v3.2" stroke-opacity="0.58" /><path d="m11.6 11.6 2.5 7.6 1.5-3.6 3.6-1.5-7.6-2.5Z" />',
    viewport:
      '<path d="M12.2 16.25H5.75A1.75 1.75 0 0 1 4 14.5V6.75A1.75 1.75 0 0 1 5.75 5h10.5A1.75 1.75 0 0 1 18 6.75v1.3" stroke-opacity="0.68" /><path d="M8.5 19.25h3.7" stroke-opacity="0.45" /><rect x="14.5" y="10" width="5.5" height="9.25" rx="1.4" /><path d="M16.65 17h1.2" stroke-opacity="0.5" />',
    viewportTablet:
      '<rect x="5" y="4" width="14" height="16" rx="2.2" /><path d="M10.5 17.25h3" stroke-opacity="0.48" />',
    viewportMobile:
      '<rect x="7" y="3.75" width="10" height="16.5" rx="2.3" /><path d="M10.75 6.4h2.5" stroke-opacity="0.42" /><path d="M10.4 17.5h3.2" stroke-opacity="0.48" />',
  };
  return `<svg class="ui-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">${
    paths[name]
  }</svg>`;
}
