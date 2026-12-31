import { selectMenuLayout } from "./WebUiSelectLayout.js";
import type { bindHoverCards } from "./WebUiHoverCards.js";

/** Expose the selected value alongside the control's stable accessible name. */
function syncSelectedValue(
  select: HTMLSelectElement,
  trigger: HTMLButtonElement,
  value: HTMLElement,
): void {
  const option = select.selectedOptions[0] ?? select.options[0];
  const label = option?.dataset.displayLabel || option?.textContent || "—";
  if (value.textContent !== label) value.textContent = label;
  if (select.id === "permissionSelect" || select.id === "effortSelect")
    trigger.dataset.value = select.value;
  if (select.id === "effortSelect")
    trigger.title = trigger.getAttribute("aria-label") + " · " + label;
  value.id = select.id + "SelectedValue";
  trigger.setAttribute("aria-describedby", value.id);
}

/** Preserve provider grouping and disabled options when the catalog changes. */
function prepareOptions(menu: HTMLElement) {
  const groups = new Map<HTMLOptGroupElement, HTMLElement>();
  return (option: HTMLOptionElement, button: HTMLButtonElement) => {
    const parent = option.parentElement;
    const description = option.getAttribute("aria-description");
    if (description) button.setAttribute("aria-description", description);
    if (description && menu.id === "permissionSelectMenu") {
      const caption = document.createElement("small");
      caption.textContent = description;
      caption.setAttribute("aria-hidden", "true");
      button.append(caption);
    } else button.title = option.label;
    button.disabled = option.disabled;
    if (!(parent instanceof HTMLOptGroupElement)) {
      menu.append(button);
      return;
    }
    button.disabled ||= parent.disabled;
    let group = groups.get(parent);
    if (!group) {
      group = document.createElement("div");
      group.className = "select-group";
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", parent.label);
      const heading = document.createElement("div");
      heading.className = "select-heading";
      heading.setAttribute("aria-hidden", "true");
      heading.textContent = parent.label;
      group.append(heading);
      groups.set(parent, group);
      menu.append(group);
    }
    group.append(button);
  };
}

function selectOptionKey(option: HTMLOptionElement) {
  const parent = option.parentElement;
  const group = parent instanceof HTMLOptGroupElement ? parent : undefined;
  return [
    option.value,
    option.label,
    option.disabled,
    group?.label,
    group?.disabled,
    option.getAttribute("aria-description"),
  ];
}

function selectMinimumWidth(control: HTMLElement): number {
  if (control.classList.contains("access-control")) return 292;
  if (control.classList.contains("model-control")) return 250;
  return control.classList.contains("effort-control") ? 132 : 164;
}

function focusMenuButton(button: HTMLButtonElement) {
  button.focus({ preventScroll: true });
  button.scrollIntoView({ block: "nearest" });
}

/** A hover preview shares dismissal with the usage meter and never takes typing focus. */
function bindPermissionPreview(
  trigger: HTMLButtonElement,
  menu: HTMLElement,
  createHover: ReturnType<typeof bindHoverCards>,
  open: () => void,
  close: () => void,
) {
  let preview = false;
  let suppressUntil = 0;
  let parkedPointer: { x: number; y: number } | null = null;
  const hover = createHover(close);
  let retry: number | undefined;
  const cancelRetry = () => window.clearTimeout(retry);
  document.addEventListener("cobun:surface-change", () => {
    cancelRetry();
    suppressUntil = performance.now() + 260;
  });
  window.addEventListener("blur", cancelRetry);
  document.addEventListener("pointerdown", event => {
    cancelRetry();
    const target = event.target instanceof Node ? event.target : null;
    if (target && (trigger.contains(target) || menu.contains(target))) {
      parkedPointer = null;
      return;
    }
    parkedPointer = { x: event.clientX, y: event.clientY };
    suppressUntil = performance.now() + 360;
    if (preview && !menu.hidden) close();
  }, true);
  document.addEventListener("pointermove", event => {
    if (
      parkedPointer
      && Math.hypot(event.clientX - parkedPointer.x, event.clientY - parkedPointer.y) >= 3
    ) {
      parkedPointer = null;
    }
  }, { capture: true, passive: true });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") cancelRetry();
  }, true);
  const showPreview = () => {
    if (trigger.disabled || parkedPointer || !trigger.matches(":hover")) return;
    if (menu.hidden) {
      if (document.querySelector(".select-menu:not([hidden]):focus-within")) return;
      open();
    } else if (preview) hover.enter();
  };
  trigger.addEventListener("pointerenter", event => {
    cancelRetry();
    if (event.pointerType !== "mouse" || event.buttons || trigger.disabled) return;
    if (
      parkedPointer
      && Math.hypot(event.clientX - parkedPointer.x, event.clientY - parkedPointer.y) < 3
    ) return;
    parkedPointer = null;
    const delay = Math.max(180, Math.ceil(suppressUntil - performance.now()));
    retry = window.setTimeout(showPreview, delay);
  });
  const leave = () => {
    cancelRetry();
    if (preview) hover.leave();
  };
  trigger.addEventListener("pointerleave", leave);
  menu.addEventListener("pointerenter", () => {
    if (preview) hover.enter();
  });
  menu.addEventListener("pointerleave", leave);
  document.addEventListener("focusin", event => {
    if (!menu.hidden && event.target !== trigger && !menu.contains(event.target as Node)) close();
  });
  return {
    get preview() {
      return preview;
    },
    show(pinned: boolean) {
      preview = !pinned;
      hover.enter();
    },
    clear() {
      cancelRetry();
      hover.clear();
      preview = false;
    },
  };
}

function handleOptionKey(
  event: KeyboardEvent,
  menu: HTMLElement,
  move: (offset: number) => void,
  close: () => void,
) {
  const grid = menu.id === "permissionSelectMenu";
  if (event.key === "Escape") {
    event.preventDefault();
    close();
    return;
  }
  const steps: Record<string, number> = {
    ArrowDown: grid ? 2 : 1,
    ArrowUp: grid ? -2 : -1,
    Home: -Infinity,
    End: Infinity,
  };
  if (grid) {
    steps.ArrowLeft = -1;
    steps.ArrowRight = 1;
  }
  const step = steps[event.key];
  if (typeof step !== "number") return;
  event.preventDefault();
  if (grid && event.key.startsWith("Arrow")) {
    const buttons = Array.from(menu.querySelectorAll(".select-option:not(:disabled)"));
    const index = buttons.indexOf(document.activeElement!);
    if (
      !buttons[index + step] || (Math.abs(step) === 1
        && Math.floor(index / 2) !== Math.floor((index + step) / 2))
    ) return;
  }
  move(step);
}

/** Custom select controls with consistent geometry and keyboard behavior. */
export const WEB_UI_CLIENT_SELECT_SCRIPT = String.raw`  const selectControls = new Map();
  const selectMinimumWidth = ${selectMinimumWidth.toString()};
  const fitSelectMenu = ${selectMenuLayout.toString()};
  let selectScrollSettleTimer = 0;

  const syncSelectedValue = ${syncSelectedValue.toString()};
  const focusMenuButton = ${focusMenuButton.toString()};

  function positionSelectMenu(entry) {
    const rect = entry.trigger.getBoundingClientRect();
    const layout = fitSelectMenu({ trigger: rect, bounds: entry.control.closest("#inspectorContent")?.getBoundingClientRect(), viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
      contentHeight: entry.menu.scrollHeight + 2, minimumWidth: selectMinimumWidth(entry.control), align: entry.control.dataset.selectAlign,
      preferTop: entry.control.dataset.selectPlacement === 'top', placement: entry.openPlacement });
    for (const property of ['width', 'left', 'top', 'maxHeight']) entry.menu.style[property] = layout[property] + 'px';
    entry.menu.dataset.placement = layout.placement;
    entry.openPlacement = layout.placement;
  }

  function isSelectTriggerVisible(entry) {
    const rect = entry.trigger.getBoundingClientRect();
    const bounds = entry.control.closest('#inspectorContent')?.getBoundingClientRect();
    return rect.bottom > (bounds?.top ?? 0) && rect.top < (bounds?.bottom ?? window.innerHeight) && rect.right > 0 && rect.left < window.innerWidth;
  }

  function closeSelectControl(entry, restoreFocus) {
    if (!entry || entry.menu.hidden) return false;
    entry.menu.hidden = true;
    entry.openPlacement = undefined;
    entry.control.classList.remove('is-open');
    entry.trigger.setAttribute('aria-expanded', 'false');
    entry.trigger.removeAttribute('aria-activedescendant');
    const wasPreview = entry.permission?.preview;
    entry.permission?.clear();
    if (restoreFocus && !wasPreview) entry.trigger.focus({preventScroll:true});
    return true;
  }

  function closeOpenSelectControls(restoreFocus, except) {
    let closed = false;
    for (const entry of selectControls.values()) {
      if (entry !== except) closed = closeSelectControl(entry, restoreFocus && !closed) || closed;
    }
    return closed;
  }

  function focusSelectOption(entry, offset) {
    const options = [...entry.menu.querySelectorAll('.select-option:not(:disabled):not([hidden])')];
    if (!options.length) return;
    const current = Math.max(0, options.indexOf(document.activeElement));
    const next = Math.min(options.length - 1, Math.max(0, current + offset));
    focusMenuButton(options[next]);
    entry.trigger.setAttribute('aria-activedescendant', options[next].id);
  }

  function openSelectControl(entry, focusSelected) {
    if (entry.trigger.disabled || entry.select.disabled) return;
    entry.permission?.show(focusSelected);
    closeOpenSelectControls(false, entry);
    entry.menu.hidden = false;
    entry.control.classList.add('is-open');
    entry.trigger.setAttribute('aria-expanded', 'true');
    const searchInput = entry.menu.querySelector('.select-search');
    if (searchInput) { searchInput.value = ''; searchInput.dispatchEvent(new Event('input')); }
    positionSelectMenu(entry);
    if (focusSelected) {
      const active = entry.menu.querySelector('[aria-selected="true"]:not(:disabled)') || entry.menu.querySelector('.select-option:not(:disabled)');
      if (active) {
        focusMenuButton(active);
        entry.trigger.setAttribute('aria-activedescendant', active.id);
      }
    } else if (entry.control.classList.contains('model-control')) {
      const search = entry.menu.querySelector('.select-search');
      if (search) search.focus({ preventScroll: true });
    }
  }

  function chooseSelectOption(entry, value) {
    if (entry.select.disabled) { closeSelectControl(entry, false); return; }
    // Full Access needs a stable return target before its confirmation dialog opens.
    if (entry.permission) {
      closeSelectControl(entry, false);
      entry.trigger.focus({ preventScroll: true });
    }
    if (entry.select.value !== value) {
      entry.select.value = value;
      entry.select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    syncSelectControl(entry.select);
    closeSelectControl(entry, true);
  }

  function syncSelectControl(select) {
    const entry = selectControls.get(select);
    if (!entry) return;
    syncSelectedValue(select, entry.trigger, entry.value);
    entry.trigger.disabled = select.disabled;
    if (select.title && (select.id !== "effortSelect" || select.disabled)) entry.trigger.title = select.title;
    if (select.disabled) closeSelectControl(entry, false);
    const optionsKey = JSON.stringify([...select.options].map(${selectOptionKey.toString()}));
    if (entry.optionsKey === optionsKey) {
      entry.menu.querySelectorAll('.select-option').forEach((button) => button.setAttribute('aria-selected', String(button.dataset.value === select.value)));
      if (!entry.menu.hidden) positionSelectMenu(entry);
      return;
    }
    entry.optionsKey = optionsKey;
    const wasOpen = !entry.menu.hidden;
    const previousSearch = entry.menu.querySelector('.select-search');
    const query = wasOpen ? previousSearch?.value || '' : '';
    const focusedSearch = previousSearch && document.activeElement === previousSearch;
    const focusedValue = entry.menu.contains(document.activeElement) ? document.activeElement.dataset.value : null;
    const scrollTop = entry.menu.scrollTop;
    entry.rebuilding = true;
    entry.menu.replaceChildren();
    let searchInput = null;
    if (entry.control.classList.contains('model-control') && select.options.length > 8) {
      const searchWrap = document.createElement('div');
      searchWrap.className = 'select-search-wrap';
      searchInput = document.createElement('input');
      searchInput.type = 'search';
      searchInput.className = 'select-search';
      searchInput.autocomplete = 'off';
      searchInput.spellcheck = false;
      searchInput.placeholder = document.documentElement.lang === 'zh-TW' ? '搜尋模型…' : document.documentElement.lang.startsWith('zh') ? '搜索模型…' : 'Search models…';
      searchInput.setAttribute('aria-label', searchInput.placeholder);
      searchWrap.append(searchInput);
      entry.menu.append(searchWrap);
    }
    const optionButtons = [];
    const appendOption = (${prepareOptions.toString()})(entry.menu);
    [...select.options].forEach((option, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.id = entry.menu.id + '-option-' + index;
      button.className = 'select-option';
      button.dataset.value = option.value;
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', option.value === select.value ? 'true' : 'false');
      const label = document.createElement('span');
      label.textContent = option.label;
      button.append(label);
      optionButtons.push(button);
      button.addEventListener('click', () => chooseSelectOption(entry, option.value));
      button.addEventListener('keydown', (event) => handleOptionKey(event, entry.menu,
        offset => focusSelectOption(entry, offset), () => closeSelectControl(entry, true)));
      appendOption(option, button);
    });
    if (searchInput) {
      const empty = document.createElement('div');
      empty.className = 'select-empty';
      empty.textContent = document.documentElement.lang === 'zh-TW' ? '沒有符合的模型' : document.documentElement.lang.startsWith('zh') ? '没有匹配的模型' : 'No matching models';
      empty.hidden = true;
      entry.menu.append(empty);
      searchInput.addEventListener('input', () => {
        const query = searchInput.value.trim().toLocaleLowerCase();
        let visible = 0;
        for (const button of optionButtons) {
          const matches = !query || button.textContent.toLocaleLowerCase().includes(query);
          button.hidden = !matches;
          if (matches) visible += 1;
        }
        empty.hidden = visible > 0;
        positionSelectMenu(entry);
      });
      onShortcutKeydown(searchInput, (event) => {
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          const first = entry.menu.querySelector('.select-option:not(:disabled):not([hidden])');
          if (first) first.focus({ preventScroll: true });
        } else if (event.key === 'Escape') {
          event.preventDefault();
          closeSelectControl(entry, true);
        }
      });
    }
    if (wasOpen) {
      if (searchInput) { searchInput.value = query; searchInput.dispatchEvent(new Event('input')); }
      if (focusedSearch && searchInput) searchInput.focus({ preventScroll: true });
      else if (focusedValue !== null) {
        const target = [...entry.menu.querySelectorAll('.select-option:not(:disabled):not([hidden])')].find((button) => button.dataset.value === focusedValue);
        (target || searchInput || entry.trigger).focus({ preventScroll: true });
      }
      entry.menu.scrollTop = scrollTop;
      positionSelectMenu(entry);
    }
    entry.rebuilding = false;
  }

  const handleOptionKey = ${handleOptionKey.toString()};
  function initializeSelectControl(control) {
    const select = control.querySelector('select');
    const trigger = control.querySelector('.select-trigger');
    const value = trigger && trigger.querySelector('.select-value');
    const menu = control.querySelector('.select-menu');
    if (!select || !trigger || !value || !menu) return;
    document.body.append(menu);
    const entry = { control, select, trigger, value, menu };
    if (select.id === 'permissionSelect') entry.permission = (${bindPermissionPreview.toString()})(
      trigger, menu, createHover, () => openSelectControl(entry, false), () => closeSelectControl(entry, false));
    selectControls.set(select, entry);
    onShortcutKeydown(menu, (event) => {
      if (event.key === 'Tab') {
        // Resume the trigger's DOM order, not the portalled menu's body position.
        closeSelectControl(entry, true);
      }
    });
    menu.addEventListener('focusout', (event) => {
      if (!entry.rebuilding && !menu.contains(event.relatedTarget) && event.relatedTarget !== trigger) closeSelectControl(entry, false);
    });
    trigger.addEventListener('click', () => {
      if (menu.hidden || entry.permission?.preview) openSelectControl(entry, !!entry.permission || menu.classList.contains('settings-menu'));
      else closeSelectControl(entry, false);
    });
    trigger.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        openSelectControl(entry, true);
        if (event.key === 'ArrowUp' && !entry.permission) focusSelectOption(entry, -1);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeSelectControl(entry, false);
      }
    });
    syncSelectControl(select);
  }

  document.querySelectorAll('[data-select-control]').forEach(initializeSelectControl);
  document.addEventListener('pointerdown', (event) => {
    if (![...selectControls.values()].some((entry) => entry.control.contains(event.target) || entry.menu.contains(event.target))) {
      closeOpenSelectControls(false);
    }
  });
  window.addEventListener('resize', () => closeOpenSelectControls(false), { passive: true });
  document.addEventListener('cobun:surface-change', () => closeOpenSelectControls(false));
  document.addEventListener('scroll', (event) => {
    const insideMenu = [...selectControls.values()].some((entry) => entry.menu.contains(event.target));
    if (insideMenu) return;
    window.clearTimeout(selectScrollSettleTimer);
    for (const entry of selectControls.values()) {
      if (!entry.menu.hidden && isSelectTriggerVisible(entry)) positionSelectMenu(entry);
    }
    selectScrollSettleTimer = window.setTimeout(() => {
      for (const entry of selectControls.values()) {
        if (entry.menu.hidden) continue;
        if (!isSelectTriggerVisible(entry)) closeSelectControl(entry, false);
        else positionSelectMenu(entry);
      }
    }, 160);
  }, true);

`;
