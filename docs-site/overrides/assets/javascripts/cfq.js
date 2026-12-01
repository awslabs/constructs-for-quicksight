// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/* Progressive enhancements for the constructs-for-quicksight documentation site. No runtime dependencies. */
(() => {
  'use strict';

  const root = document.documentElement;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const menuButton = document.querySelector('[data-cfq-menu]');
  const mobileMenu = document.getElementById('cfq-mobile-menu');
  const searchToggle = document.getElementById('__search');
  let menuCloseTimer;
  let motionPaused = reducedMotion.matches;

  const stored = (key) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  };
  const store = (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* Storage is optional. */
    }
  };
  if (stored('cfq-motion') === 'paused') motionPaused = true;

  // Keep Material's stored palette state behind a native, keyboard-accessible button.
  const palette = document.querySelector("[data-md-component='palette']");
  if (palette) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'md-header__button md-icon';
    palette.hidden = true;
    palette.after(button);
    const currentToggle = () => palette.querySelector('label[for]:not([hidden])');
    const updateThemeButton = () => {
      const label = currentToggle();
      button.hidden = !label;
      if (!label) return;
      button.title = label.title;
      button.setAttribute('aria-label', label.title);
      const themeIcons = document.querySelector('[data-cfq-theme-icons]')?.content;
      const scheme =
        root.getAttribute('data-md-color-scheme') ||
        document.body.getAttribute('data-md-color-scheme') ||
        'slate';
      const glyph = themeIcons?.querySelector(
        `[data-color-scheme="${scheme === 'slate' ? 'default' : 'slate'}"]`,
      );
      button.replaceChildren(
        ...[...(glyph || label).childNodes].map((child) => child.cloneNode(true)),
      );
    };
    button.addEventListener('click', () => {
      const label = currentToggle();
      if (label) document.getElementById(label.htmlFor)?.click();
    });
    new MutationObserver(updateThemeButton).observe(palette, {
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden'],
    });
    updateThemeButton();
  }

  const closeMenu = (restoreFocus = false) => {
    if (!mobileMenu || !menuButton) return;
    clearTimeout(menuCloseTimer);
    mobileMenu.classList.remove('is-open');
    menuButton.setAttribute('aria-expanded', 'false');
    menuButton.setAttribute('aria-label', 'Open navigation');
    const finish = () => {
      mobileMenu.close();
      mobileMenu.hidden = true;
      if (restoreFocus) menuButton.focus();
    };
    // Correctness is independent of transition events, including rapid toggles.
    if (!mobileMenu.open || reducedMotion.matches || motionPaused) finish();
    else menuCloseTimer = setTimeout(finish, 180);
  };

  const openMenu = () => {
    if (!mobileMenu || !menuButton) return;
    closeDrawer();
    clearTimeout(menuCloseTimer);
    mobileMenu.hidden = false;
    if (!mobileMenu.open) mobileMenu.showModal();
    menuButton.setAttribute('aria-expanded', 'true');
    menuButton.setAttribute('aria-label', 'Close navigation');
    requestAnimationFrame(() => {
      if (menuButton.getAttribute('aria-expanded') === 'true') mobileMenu.classList.add('is-open');
    });
  };

  menuButton?.addEventListener('click', () => {
    if (menuButton.getAttribute('aria-expanded') === 'true') closeMenu(true);
    else openMenu();
  });
  if (menuButton) menuButton.disabled = false;
  document.querySelector('[data-cfq-menu-close]')?.addEventListener('click', () => closeMenu(true));
  mobileMenu?.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeMenu(true);
  });
  mobileMenu?.addEventListener('click', (event) => {
    if (event.target !== mobileMenu) return;
    const rect = mobileMenu.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    ) {
      closeMenu(true);
    }
  });
  mobileMenu?.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => closeMenu());
  });
  const openDrawer = () => {
    // The documentation drawer takes focus immediately.
    closeMenu();
    clearTimeout(menuCloseTimer);
    if (mobileMenu) {
      mobileMenu.close();
      mobileMenu.hidden = true;
    }
    if (drawer && !drawer.checked) drawer.click();
    updateDrawerState();
  };
  document.querySelector('[data-cfq-drawer]')?.addEventListener('click', openDrawer);
  document.querySelector('[data-cfq-handbook]')?.addEventListener('click', openDrawer);
  window.matchMedia('(min-width: 961px)').addEventListener('change', (event) => {
    if (event.matches) closeMenu();
  });

  const drawer = document.getElementById('__drawer');
  const handbook = document.querySelector('.md-sidebar--primary');
  const drawerMedia = window.matchMedia('(max-width: 1219px)');
  const drawerTrigger = document.querySelector('[data-cfq-handbook]');
  const drawerBackground = [
    ...document.querySelectorAll(
      '.cfq-header, .cfq-skip, .md-content, .md-sidebar--secondary, .cfq-pagination, .cfq-footer, .md-top',
    ),
  ];
  const drawerClose = document.createElement('button');
  drawerClose.type = 'button';
  drawerClose.className = 'cfq-handbook-close';
  drawerClose.textContent = 'Close contents';
  drawerClose.hidden = true;
  drawerClose.addEventListener('click', () => closeDrawer(true));
  if (handbook) {
    handbook.id = 'cfq-handbook';
    handbook.prepend(drawerClose);
  }
  function updateDrawerState() {
    const open = Boolean(drawer?.checked && drawerMedia.matches && handbook);
    root.classList.toggle('cfq-drawer-open', open);
    drawerTrigger?.setAttribute('aria-expanded', String(open));
    drawerClose.hidden = !open;
    drawerBackground.forEach((element) => {
      element.inert =
        open || (Boolean(searchToggle?.checked) && !element.classList.contains('cfq-header'));
    });
    if (handbook) {
      if (open) {
        handbook.setAttribute('role', 'dialog');
        handbook.setAttribute('aria-modal', 'true');
        handbook.setAttribute('aria-label', 'Documentation contents');
        drawerClose.focus();
      } else {
        handbook.removeAttribute('role');
        handbook.removeAttribute('aria-modal');
        handbook.removeAttribute('aria-label');
      }
    }
  }
  function closeDrawer(restoreFocus = false) {
    if (!drawer?.checked) return;
    drawer.checked = false;
    drawer.dispatchEvent(new Event('change', { bubbles: true }));
    updateDrawerState();
    if (restoreFocus) {
      const trigger = drawerTrigger?.getClientRects().length ? drawerTrigger : menuButton;
      trigger?.focus();
    }
  }
  drawer?.addEventListener('change', updateDrawerState);
  handbook?.querySelectorAll('a[href]').forEach((link) => {
    link.addEventListener('click', () => closeDrawer());
  });
  drawerMedia.addEventListener('change', updateDrawerState);
  document.querySelector(".md-overlay[for='__drawer']")?.addEventListener('click', (event) => {
    event.preventDefault();
    closeDrawer(true);
  });
  updateDrawerState();
  document.querySelectorAll('[data-cfq-handbook]').forEach((button) => {
    button.disabled = false;
  });

  const openSearch = () => {
    if (!searchToggle) return;
    closeDrawer();
    closeMenu();
    // A native navigation dialog must yield before another modal takes focus.
    clearTimeout(menuCloseTimer);
    if (mobileMenu) {
      mobileMenu.close();
      mobileMenu.hidden = true;
    }
    if (!searchToggle.checked) searchToggle.click();
    requestAnimationFrame(() =>
      document.querySelector("[data-md-component='search-query']")?.focus(),
    );
  };
  const searchButton = document.querySelector('[data-cfq-search]');
  searchButton?.addEventListener('click', openSearch);
  const searchDialog = document.querySelector('.md-search');
  if (searchDialog) searchDialog.id = 'cfq-search-dialog';
  searchDialog?.setAttribute('aria-label', 'Search documentation');
  searchDialog?.setAttribute('aria-modal', 'true');
  const searchBackground = [
    ...document.querySelectorAll(
      '.md-container, .cfq-skip, .cfq-brand, .cfq-header__links, .cfq-header__actions, #cfq-mobile-menu',
    ),
  ];
  const updateSearchState = () => {
    const open = Boolean(searchToggle?.checked);
    document.querySelector('[data-cfq-search]')?.setAttribute('aria-expanded', String(open));
    searchBackground.forEach((element) => {
      element.inert = open;
    });
    if (!open && searchDialog?.contains(document.activeElement)) {
      document.querySelector('[data-cfq-search]')?.focus();
    }
    searchDialog?.setAttribute('aria-hidden', String(!open));
  };
  searchToggle?.addEventListener('change', updateSearchState);
  updateSearchState();
  if (searchToggle && searchButton) searchButton.disabled = false;
  const searchQuery = document.querySelector("[data-md-component='search-query']");
  // Material listens for keyup. Also refresh when a query is pasted or autofilled.
  searchQuery?.addEventListener('input', () => {
    searchQuery.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
  });
  const shortcut = document.querySelector('[data-cfq-shortcut]');
  if (shortcut && !/Mac|iPhone|iPad/.test(navigator.platform)) shortcut.textContent = 'Ctrl K';

  // Tab stays inside an open dialog: the navigation menu, the contents drawer, or the search.
  const trapTab = (event, container, selector) => {
    const controls = [...container.querySelectorAll(selector)].filter(
      (element) => element.tabIndex >= 0 && element.getClientRects().length,
    );
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (
      first &&
      (!container.contains(document.activeElement) ||
        (event.shiftKey && document.activeElement === first) ||
        (!event.shiftKey && document.activeElement === last))
    ) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  };
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Tab' && mobileMenu?.open) {
        trapTab(event, mobileMenu, 'a[href], button:not([disabled]), [tabindex]');
      }
      if (event.key === 'Tab' && drawer?.checked && drawerMedia.matches && handbook) {
        trapTab(event, handbook, 'a[href], button, [tabindex]');
      }
      if (event.key === 'Tab' && searchToggle?.checked && searchDialog) {
        // Material closes search on Tab. Preserve normal Tab navigation inside this dialog.
        event.stopPropagation();
        trapTab(
          event,
          searchDialog,
          'a[href], button:not([disabled]), input:not([disabled]), [tabindex]',
        );
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        openSearch();
      }
      if (event.key === 'Escape') {
        if (searchToggle?.checked) {
          searchToggle.click();
          document.querySelector('[data-cfq-search]')?.focus();
        } else if (!mobileMenu?.hidden) {
          closeMenu(true);
        } else if (drawer?.checked && drawerMedia.matches) {
          event.preventDefault();
          closeDrawer(true);
        }
      }
    },
    true,
  );

  const updateMotion = () => {
    root.classList.toggle('cfq-motion-paused', motionPaused);
    document.querySelectorAll('[data-cfq-motion]').forEach((button) => {
      button.setAttribute('aria-pressed', String(motionPaused));
      button.disabled = reducedMotion.matches;
      button.querySelector('span:last-child').textContent = reducedMotion.matches
        ? 'Reduced motion'
        : motionPaused
          ? 'Motion paused'
          : 'Pause motion';
    });
    window.dispatchEvent(
      new CustomEvent('cfq:motionchange', {
        detail: { paused: motionPaused, reduced: reducedMotion.matches },
      }),
    );
  };
  document.querySelectorAll('[data-cfq-motion]').forEach((button) => {
    button.addEventListener('click', () => {
      motionPaused = !motionPaused;
      store('cfq-motion', motionPaused ? 'paused' : 'enabled');
      updateMotion();
    });
  });
  reducedMotion.addEventListener('change', (event) => {
    motionPaused = event.matches || stored('cfq-motion') === 'paused';
    updateMotion();
  });
  updateMotion();

  // Give framework-generated navigation landmarks distinct, descriptive names.
  // Indexed sections use a chevron-only label, so their visible title is more useful.
  const labelNavigation = () => {
    document.querySelector('.md-path')?.setAttribute('aria-label', 'Breadcrumb');
    document.querySelectorAll('.md-sidebar--primary nav').forEach((navigation) => {
      if (!navigation.matches('.md-nav--primary') && !navigation.hasAttribute('aria-labelledby')) {
        return;
      }
      const title = navigation.querySelector(':scope > .md-nav__title')?.textContent.trim();
      navigation.removeAttribute('aria-labelledby');
      navigation.setAttribute(
        'aria-label',
        title ? `Documentation: ${title}` : 'Documentation chapters',
      );
    });
    document.querySelectorAll('.md-code__nav').forEach((navigation, index) => {
      navigation.setAttribute('aria-label', `Code example ${index + 1} controls`);
    });
    document.querySelectorAll('pre > code').forEach((code) => {
      if (code.scrollWidth > code.clientWidth || code.scrollHeight > code.clientHeight) {
        code.setAttribute('tabindex', '0');
      }
    });
  };
  labelNavigation();
  requestAnimationFrame(labelNavigation);
  // Material adds code controls and search snippets after the initial render.
  let labelsPending = false;
  const scheduleLabels = () => {
    if (labelsPending) return;
    labelsPending = true;
    requestAnimationFrame(() => {
      labelsPending = false;
      labelNavigation();
    });
  };
  new MutationObserver(scheduleLabels).observe(document.body, { childList: true, subtree: true });
  window.addEventListener('resize', scheduleLabels, { passive: true });

  if ('IntersectionObserver' in window && !reducedMotion.matches) {
    root.classList.add('cfq-motion-ready');
    const reveals = new IntersectionObserver(
      (entries, observer) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        });
      },
      { threshold: 0.08, rootMargin: '0px 0px -25px 0px' },
    );
    document.querySelectorAll('[data-cfq-reveal]').forEach((element) => reveals.observe(element));
  }
})();
