(() => {
  'use strict';

  const buttonClass = 'pswp__button--astro-rotate';
  const captionToggleClass = 'pswp__button--astro-caption-toggle';
  const captionHiddenClass = 'astro-caption-hidden';
  const rotationAttribute = 'data-astro-rotation';
  const fullscreenRoute = '/index.php/observatory/astronomy-observations';
  const options = window.Joomla?.getOptions?.('astroapiPhoca') || {};
  const statusLabels = {
    idle: 'Bereit',
    uploading: 'Upload läuft',
    waiting: 'Upload wird stabilisiert',
    verifying: 'Dateien werden geprüft',
    importing: 'Import läuft',
    syncing_phoca: 'Phoca-Synchronisation läuft',
    error: 'Importfehler',
    sync_error: 'Phoca-Synchronisationsfehler',
    unavailable: 'AstroAPI nicht erreichbar',
    unknown: 'Status unbekannt',
  };

  const csrfTokenName = () => {
    const tokenFromOptions = window.Joomla?.getOptions?.('csrf.token');
    if (typeof tokenFromOptions === 'string' && tokenFromOptions.length > 0) {
      return tokenFromOptions;
    }

    const scriptOptions = document.querySelector('script.joomla-script-options');
    const raw = scriptOptions?.textContent || '';
    const match = raw.match(/"csrf\.token":"([a-zA-Z0-9]+)"/);
    return match?.[1] || null;
  };

  const prepareSetMainForm = (form) => {
    if (!(form instanceof HTMLFormElement) || !form.classList.contains('astro-set-main-form')) {
      return;
    }

    const currentPath = window.location.pathname + window.location.search + window.location.hash;
    const returnInput = form.querySelector('input[name="return"]');
    if (returnInput instanceof HTMLInputElement) {
      returnInput.value = btoa(currentPath);
    }

    const token = csrfTokenName();
    if (!token) {
      return;
    }

    form.querySelectorAll('input[type="hidden"]').forEach((input) => {
      if (input.name !== token && /^[a-zA-Z0-9]{20,}$/.test(input.name)) {
        input.remove();
      }
    });

    let tokenInput = form.querySelector(`input[name="${token}"]`);
    if (!(tokenInput instanceof HTMLInputElement)) {
      tokenInput = document.createElement('input');
      tokenInput.type = 'hidden';
      tokenInput.name = token;
      form.appendChild(tokenInput);
    }
    tokenInput.value = '1';
  };

  const captionImageUrls = () => {
    const original = document.querySelector('[data-astro-image-role="original"]')?.getAttribute('href') || null;
    const updatedLinks = Array.from(document.querySelectorAll('[data-astro-image-role="updated"]'))
      .map((link) => link.getAttribute('href'))
      .filter((url) => typeof url === 'string');
    const imageUpdatedLinks = updatedLinks.filter((url) =>
      /\.(?:jpg|jpeg|png|webp|avif)$/i.test(url)
    );
    const updated = imageUpdatedLinks.at(-1) || updatedLinks.at(-1) || null;
    return { original, updated };
  };

  const setDisplayedImageUrl = (url) => {
    if (!url) {
      return;
    }
    document.querySelectorAll('.pswp__img, .pg-detail-image img, img.pg-detail-image').forEach((image) => {
      if (image instanceof HTMLImageElement) {
        image.src = url;
        image.removeAttribute('srcset');
      }
    });
  };

  const installCompareControl = () => {
    const { original, updated } = captionImageUrls();
    if (!original || !updated) {
      return;
    }

    const createCompareButton = (container, overlayLabel) => {
      if (container.querySelector('.astro-compare-button')) {
        return;
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = overlayLabel ? 'astro-compare-button' : 'pswp__button pswp__button--astro-compare';
      button.textContent = 'Hold: Original';
      button.title = 'Hold to see original; release to see improved';
      button.setAttribute('aria-label', button.title);
      button.style.touchAction = 'none';

      const showOriginal = (event) => {
        event.preventDefault?.();
        event.stopPropagation();
        setDisplayedImageUrl(original);
        button.classList.add('is-pressed');
      };
      const showUpdated = (event) => {
        event?.preventDefault?.();
        event?.stopPropagation();
        setDisplayedImageUrl(updated);
        button.classList.remove('is-pressed');
      };
      button.addEventListener('pointerdown', showOriginal);
      button.addEventListener('pointerup', showUpdated);
      button.addEventListener('pointercancel', showUpdated);
      button.addEventListener('pointerleave', showUpdated);
      container.appendChild(button);
    };

    document.querySelectorAll('.astro-processing-controls').forEach((controls) => {
      createCompareButton(controls, true);
    });

    const topBar = document.querySelector('.pswp__top-bar');
    if (!topBar) {
      return;
    }
    createCompareButton(topBar, false);
    setDisplayedImageUrl(updated);
  };

  const pollProcessingJob = async (observationId, statusElement, button) => {
    if (!options.processingStatusUrl) {
      statusElement.textContent = 'Processing API unavailable';
      button.disabled = false;
      return;
    }

    const url = new URL(options.processingStatusUrl, window.location.origin);
    url.searchParams.set('observation_id', String(observationId));

    for (let attempt = 0; attempt < 720; attempt++) {
      try {
        const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
        const result = await response.json();
        const job = result.job;
        if (!result.active && job?.status === 'completed') {
          statusElement.textContent = 'Improved image ready';
          button.textContent = 'Generate another improved image';
          button.disabled = false;
          window.setTimeout(() => window.location.reload(), 750);
          return;
        }
        if (!result.active && job?.status === 'failed') {
          throw new Error(job.error_text || 'Processing failed');
        }
        if (job) {
          if (job.status === 'queued') {
            const ahead = Number(result.queue_position || 0);
            statusElement.textContent = ahead > 0
              ? `Queued — ${ahead} job${ahead === 1 ? '' : 's'} ahead`
              : 'Queued — waiting for worker';
          } else if (job.status === 'running') {
            let elapsed = '';
            const seconds = Math.max(0, Number(result.elapsed_seconds || 0));
            const hours = Math.floor(seconds / 3600);
            const minutes = Math.floor((seconds % 3600) / 60);
            const remaining = seconds % 60;
            elapsed = hours > 0
              ? ` — ${hours}h ${minutes}m ${remaining}s`
              : minutes > 0
                ? ` — ${minutes}m ${remaining}s`
                : ` — ${remaining}s`;
            if (job.stage === 'AI denoising') {
              statusElement.textContent = result.active_process
                ? `AI denoising is running${elapsed}`
                : `AI denoising is preparing${elapsed}`;
            } else {
              statusElement.textContent = `${job.stage || 'Processing'} (${job.progress || 0}%)${elapsed}`;
            }
          }
        }
      } catch (error) {
        statusElement.textContent = error.message;
        button.disabled = false;
        return;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 5000));
    }

    statusElement.textContent = 'Processing is still running';
    button.disabled = false;
  };

  const restoreProcessingStatus = async (observationId, statusElement, button) => {
    if (!options.processingStatusUrl) {
      return;
    }

    const url = new URL(options.processingStatusUrl, window.location.origin);
    url.searchParams.set('observation_id', String(observationId));

    try {
      const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
      const result = await response.json();
      const job = result.job;
      if (result.active && job) {
        button.disabled = true;
        button.textContent = 'Processing...';
        if (job.status === 'queued') {
          const ahead = Number(result.queue_position || 0);
          statusElement.textContent = ahead > 0
            ? `Queued — ${ahead} job${ahead === 1 ? '' : 's'} ahead`
            : 'Queued — waiting for worker';
        } else {
          const elapsedSeconds = Math.max(0, Number(result.elapsed_seconds || 0));
          const minutes = Math.floor(elapsedSeconds / 60);
          const remaining = elapsedSeconds % 60;
          statusElement.textContent = `${job.stage || 'Processing'} (${job.progress || 0}%) — ${minutes}m ${remaining}s`;
        }
        pollProcessingJob(observationId, statusElement, button);
      }
    } catch {
      // Leave the controls usable if status restoration fails.
    }
  };

  const installProcessingControls = () => {
    const detailImage = document.querySelector('img.pg-detail-image');
    const explicitDetailView =
      new URL(window.location.href).searchParams.get('view') === 'detail';
    if (!detailImage && !explicitDetailView) {
      return;
    }

    document.querySelectorAll('.astro-processing-controls').forEach((controls) => {
      if (!(controls instanceof HTMLElement) || controls.dataset.astroBound === '1') {
        return;
      }
      controls.dataset.astroBound = '1';

      const button = controls.querySelector('.astro-process-button');
      const statusElement = controls.querySelector('.astro-process-status');
      if (!(button instanceof HTMLButtonElement) || !(statusElement instanceof HTMLElement)) {
        return;
      }

      button.addEventListener('click', async () => {
        const observationId = Number(controls.dataset.observationId || 0);
        if (!observationId || !options.processingStartUrl) {
          statusElement.textContent = 'Observation or processing API unavailable';
          return;
        }

        button.disabled = true;
        button.textContent = 'Starting pipeline...';
        statusElement.textContent = 'Queuing';

        const form = new FormData();
        form.append('observation_id', String(observationId));
        const backgroundInput = controls.querySelector('.astro-processing-background');
        const denoiseInput = controls.querySelector('.astro-processing-denoise');
        form.append(
          'background_extraction',
          backgroundInput instanceof HTMLInputElement && backgroundInput.checked ? '1' : '0'
        );
        form.append(
          'denoise',
          denoiseInput instanceof HTMLInputElement && denoiseInput.checked ? '1' : '0'
        );
        const token = csrfTokenName();
        if (token) {
          form.append(token, '1');
        }

        try {
          const response = await fetch(options.processingStartUrl, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
            body: form,
          });
          const result = await response.json();
          if (!response.ok || !result.success) {
            throw new Error(result.message || 'Could not start processing');
          }
          button.textContent = 'Processing...';
          pollProcessingJob(observationId, statusElement, button);
        } catch (error) {
          statusElement.textContent = error.message;
          button.disabled = false;
          button.textContent = 'Generate improved image';
        }
      });

      const observationId = Number(controls.dataset.observationId || 0);
      if (observationId) {
        restoreProcessingStatus(observationId, statusElement, button);
      }
    });
  };

  const installFlatDetailView = () => {
    const detailBox = document.querySelector('#phocagallery.pg-detail-item-box');
    const detailImage = document.querySelector('img.pg-detail-image');
    if (!detailBox || !detailImage) {
      return;
    }
    if (document.querySelector('.astro-detail-view-toolbar')) {
      return;
    }

    document.body.classList.add('astro-detail-view');

    const toolbar = document.createElement('nav');
    toolbar.className = 'astro-detail-view-toolbar';
    toolbar.setAttribute('aria-label', 'Observation detail navigation');

    const back = document.createElement('a');
    back.className = 'astro-detail-view-button';
    back.textContent = 'All Observations';
    back.href = `/index.php?option=com_phocagallery&view=categories&tmpl=component&astroapi_flat=1&Itemid=290`;

    const fit = document.createElement('button');
    fit.type = 'button';
    fit.className = 'astro-detail-view-button';
    fit.textContent = 'Fit';
    fit.setAttribute('aria-pressed', 'true');
    document.body.classList.add('astro-detail-fit');
    fit.addEventListener('click', () => {
      const isFit = document.body.classList.toggle('astro-detail-fit');
      document.body.classList.toggle('astro-detail-large', !isFit);
      fit.textContent = isFit ? 'Fit' : 'Large';
      fit.setAttribute('aria-pressed', isFit ? 'true' : 'false');
    });

    toolbar.append(back, fit);

    const currentUrl = new URL(window.location.href);
    const flatDetail = currentUrl.searchParams.get('astroapi_flat_detail') === '1';
    if (flatDetail) {
      const prev = document.createElement('button');
      prev.type = 'button';
      prev.className = 'astro-detail-view-button';
      prev.textContent = 'Previous';

      const next = document.createElement('button');
      next.type = 'button';
      next.className = 'astro-detail-view-button';
      next.textContent = 'Next';

      const navigate = async (direction) => {
        if (!options.flatUrl) {
          return;
        }
        const ordering = currentUrl.searchParams.get('ordering') || 'ordering_asc';
        let limit = Math.max(1, Math.min(100, Number(currentUrl.searchParams.get('limit') || 20)));
        let limitstart = Math.max(0, Number(currentUrl.searchParams.get('limitstart') || 0));
        const flatIndexParam = currentUrl.searchParams.get('flat_index');
        let flatIndex = flatIndexParam !== null ? Number(flatIndexParam) : null;
        const idMatch = (currentUrl.searchParams.get('id') || '').match(/^(\d+)(?::|$)/);
        const currentId = idMatch ? Number(idMatch[1]) : 0;
        if (!currentId) {
          return;
        }

        const fetchPage = async (start) => {
          const apiUrl = new URL(options.flatUrl, window.location.origin);
          apiUrl.searchParams.set('limit', String(limit));
          apiUrl.searchParams.set('limitstart', String(start));
          apiUrl.searchParams.set('ordering', ordering);
          apiUrl.searchParams.set('Itemid', '290');
          const response = await fetch(apiUrl, {
            credentials: 'same-origin',
            cache: 'no-store',
          });
          const result = await response.json();
          if (!response.ok || !result.success) {
            return null;
          }
          return result;
        };

        if (flatIndex === null) {
          let searchStart = 0;
          let searchPage = null;
          do {
            searchPage = await fetchPage(searchStart);
            if (!searchPage) {
              break;
            }
            const foundIndex = searchPage.items.findIndex((item) => item.id === currentId);
            if (foundIndex >= 0) {
              flatIndex = searchStart + foundIndex;
              break;
            }
            searchStart += limit;
          } while (searchPage.items.length > 0 && searchStart < searchPage.total);
        }
        if (flatIndex === null) {
          return;
        }

        const targetIndex = flatIndex + direction;
        if (targetIndex < 0) {
          return;
        }
        const targetStart = Math.floor(targetIndex / limit) * limit;
        const targetPage = await fetchPage(targetStart);
        if (!targetPage || targetIndex >= targetPage.total) {
          return;
        }
        const target = targetPage.items[targetIndex - targetStart];

        if (target?.detailUrl) {
          const targetUrl = new URL(target.detailUrl, window.location.origin);
          targetUrl.searchParams.set('flat_index', String(targetIndex));
          window.location.assign(targetUrl.pathname + targetUrl.search + targetUrl.hash);
        }
      };

      prev.addEventListener('click', () => navigate(-1));
      next.addEventListener('click', () => navigate(1));
      toolbar.append(prev, next);
    }

    toolbar.append(back);
    document.body.appendChild(toolbar);
  };

  const categoryIdFromUrl = (value) => {
    try {
      const url = new URL(value, window.location.href);
      const segments = url.pathname.split('/').filter(Boolean);
      for (let index = segments.length - 1; index >= 0; index--) {
        const match = segments[index].match(/^(\d+)-/);
        if (match) {
          return match[1];
        }
      }
    } catch {
      return null;
    }

    return null;
  };

  const renderFlatGallery = async () => {
    if (!options.flatUrl || !new URL(window.location.href).searchParams.has('astroapi_flat')) {
      return;
    }

    const gallery = document.querySelector('#phocagallery');
    if (!gallery) {
      return;
    }
    if (gallery.dataset.astroapiFlat === 'loading' || gallery.dataset.astroapiFlat === 'ready') {
      return;
    }
    gallery.dataset.astroapiFlat = 'loading';

    const currentUrl = new URL(window.location.href);
    const limit = Math.max(1, Math.min(100, Number(currentUrl.searchParams.get('limit') || 20)));
    const limitstart = Math.max(0, Number(currentUrl.searchParams.get('limitstart') || 0));
    const ordering = currentUrl.searchParams.get('ordering') || 'ordering_asc';

    const apiUrl = new URL(options.flatUrl, window.location.origin);
    apiUrl.searchParams.set('limit', String(limit));
    apiUrl.searchParams.set('limitstart', String(limitstart));
    apiUrl.searchParams.set('ordering', ordering);
    apiUrl.searchParams.set('Itemid', '290');

    try {
      const response = await fetch(apiUrl, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Accept': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.message || 'Could not load observations');
      }

      gallery.innerHTML = `
        <a class="astro-phoca-home" href="${options.homeUrl || '/'}">← ${options.homeLabel || 'Back to Intranet'}</a>
        <section class="astro-flat-gallery-controls" aria-label="Gallery controls">
          <label>Ordering
            <select id="astro-flat-ordering" class="form-select">
              <option value="ordering_asc">Ordering Ascending</option>
              <option value="ordering_desc">Ordering Descending</option>
              <option value="title_asc">Title Ascending</option>
              <option value="title_desc">Title Descending</option>
              <option value="date_desc">Date Descending</option>
              <option value="date_asc">Date Ascending</option>
              <option value="id_desc">Newest Added</option>
              <option value="id_asc">Oldest Added</option>
            </select>
          </label>
          <label>Display Num
            <select id="astro-flat-limit" class="form-select">
              ${[10, 20, 50, 100].map((value) => `<option value="${value}">${value}</option>`).join('')}
            </select>
          </label>
        </section>
        <section class="astro-flat-gallery-grid">
          ${result.items.map((item) => `
            <article class="astro-flat-gallery-item">
              <a href="${item.detailUrl}" title="${item.title.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}">
                <img src="${item.imageUrl}" alt="${item.title.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}" loading="lazy">
              </a>
              <div class="astro-flat-gallery-title">${item.title}</div>
            </article>
          `).join('')}
        </section>
        <nav class="astro-flat-gallery-pagination" aria-label="Pagination"></nav>
      `;

      const orderingSelect = gallery.querySelector('#astro-flat-ordering');
      orderingSelect.value = ordering;
      orderingSelect.addEventListener('change', () => {
        const url = new URL(window.location.href);
        url.searchParams.set('ordering', orderingSelect.value);
        url.searchParams.set('limitstart', '0');
        window.location.assign(url.pathname + url.search + url.hash);
      });

      const limitSelect = gallery.querySelector('#astro-flat-limit');
      limitSelect.value = String(limit);
      limitSelect.addEventListener('change', () => {
        const url = new URL(window.location.href);
        url.searchParams.set('limit', limitSelect.value);
        url.searchParams.set('limitstart', '0');
        window.location.assign(url.pathname + url.search + url.hash);
      });

      const pagination = gallery.querySelector('.astro-flat-gallery-pagination');
      const totalPages = Math.ceil(result.total / result.limit);
      const currentPage = Math.floor(result.limitstart / result.limit);
      for (let page = 0; page < totalPages; page++) {
        const link = document.createElement('a');
        link.textContent = String(page + 1);
        link.href = (() => {
          const url = new URL(window.location.href);
          url.searchParams.set('limitstart', String(page * result.limit));
          return url.pathname + url.search + url.hash;
        })();
        if (page === currentPage) {
          link.className = 'active';
          link.setAttribute('aria-current', 'page');
        }
        pagination.appendChild(link);
      }

      gallery.dataset.astroapiFlat = 'ready';
    } catch (error) {
      gallery.innerHTML = `<div class="astro-flat-gallery-error">${error.message}</div>`;
      gallery.dataset.astroapiFlat = 'error';
    }
  };

  const decorateGallery = () => {
    const gallery = document.querySelector('#phocagallery');
    if (!gallery || !options.homeUrl) {
      return;
    }

    let home = document.querySelector('.astro-phoca-home');
    if (!home) {
      home = document.createElement('a');
      home.className = 'astro-phoca-home';
      home.href = options.homeUrl;
      home.textContent = `← ${options.homeLabel || 'Back to Intranet'}`;
      gallery.prepend(home);
    }

    if (!document.querySelector('.astro-import-status')) {
      const status = document.createElement('section');
      status.className = 'astro-import-status';
      status.setAttribute('aria-live', 'polite');
      status.innerHTML = `
        <span class="astro-import-status__dot"></span>
        <strong>AstroAPI Import</strong>
        <span class="astro-import-status__text">Status wird geladen…</span>
      `;
      gallery.insertBefore(status, home.nextSibling);
    }

    if (!document.querySelector('.astro-classification-filter') && options.classificationTags?.length) {
      const filter = document.createElement('div');
      filter.className = 'astro-classification-filter';
      const label = document.createElement('label');
      label.htmlFor = 'astro-classification-select';
      label.textContent = 'Klassifikation';
      const select = document.createElement('select');
      select.id = 'astro-classification-select';
      select.className = 'form-select';
      select.append(new Option('Alle Beobachtungen', ''));
      options.classificationTags.forEach((tag) => {
        select.append(new Option(
          `${tag.title.replaceAll('_', ' ')} (${tag.count})`,
          String(tag.id)
        ));
      });
      const activeTag = new URL(window.location.href).searchParams.get('tagid');
      if (activeTag) {
        select.value = activeTag;
      }
      select.addEventListener('change', () => {
        const url = new URL(fullscreenRoute, window.location.origin);
        if (select.value) {
          url.pathname += '/category';
          url.searchParams.set('tagid', select.value);
          url.searchParams.delete('astroapi_flat');
        } else {
          url.searchParams.set('astroapi_flat', '1');
        }
        if (new URL(window.location.href).searchParams.get('tmpl') === 'component') {
          url.searchParams.set('tmpl', 'component');
        }
        window.location.assign(url.pathname + url.search + url.hash);
      });
      filter.append(label, select);
      gallery.insertBefore(filter, document.querySelector('.astro-import-status').nextSibling);
    }

    document.querySelectorAll('form select.form-select').forEach((select) => {
      select.style.setProperty('background-color', '#000', 'important');
      select.style.setProperty('appearance', 'none', 'important');
      select.style.setProperty('color', '#fff', 'important');
      select.style.setProperty('border-color', '#555', 'important');
      select.style.setProperty('color-scheme', 'dark');
      select.querySelectorAll('option').forEach((option) => {
        option.style.setProperty('background-color', '#000', 'important');
        option.style.setProperty('color', '#fff', 'important');
      });
    });

    document.querySelectorAll('.pg-category-box, .pg-item-box').forEach((box) => {
      const title = box.querySelector('.pg-item-box-title.category, .pg-category-box-title');
      const categoryLink = box.querySelector('a[href*="astronomy-observations"]');
      if (!title || !categoryLink) {
        return;
      }

      const categoryId = categoryIdFromUrl(categoryLink.href);
      const count = categoryId && options.categoryCounts
        ? Number(options.categoryCounts[categoryId] ?? 0)
        : 0;
      let badge = title.querySelector('.pg-category-box-count');
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'pg-category-box-count astro-category-total';
        title.appendChild(badge);
      }
      const badgeText = ` (${count})`;
      if (badge.textContent !== badgeText) {
        badge.textContent = badgeText;
      }

      box.querySelectorAll('a[href*="tagid="]').forEach((tagLink) => {
        tagLink.classList.add('astro-tile-classification-hidden');
      });
    });
  };

  const updateImportStatus = async () => {
    const element = document.querySelector('.astro-import-status');
    if (!element || !options.statusUrl) {
      return;
    }

    const text = element.querySelector('.astro-import-status__text');
    try {
      const response = await fetch(options.statusUrl, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
      });
      const status = await response.json();
      const phase = status.watcher?.phase || 'unavailable';
      const remaining = Number(status.watcher?.remaining_seconds || 0);
      const pending = Number(status.pending_observations || 0);
      const newObservations = Number(status.new_observations || 0);
      const existingObservations = Number(status.existing_observations || 0);
      let detail = statusLabels[phase] || phase;
      if (phase === 'waiting' && remaining > 0) {
        detail += ` (${Math.ceil(remaining)} s)`;
      }
      if (status.watcher?.files > 0) {
        detail += ` · ${status.watcher.files} Datei(en)`;
      }
      if (pending > 0) {
        detail += ` · ${pending} Beobachtung(en) bereit`;
      }
      if (['importing', 'syncing_phoca'].includes(phase)) {
        detail += ` · ${newObservations} neu, ${existingObservations} bestehend`;
      }
      element.dataset.phase = phase;
      text.textContent = detail;
    } catch {
      element.dataset.phase = 'unavailable';
      text.textContent = statusLabels.unavailable;
    }
  };

  const preserveFullscreenNavigation = () => {
    if (new URL(window.location.href).searchParams.get('tmpl') !== 'component') {
      return;
    }

    document.querySelectorAll('a[href]').forEach((link) => {
      const href = link.getAttribute('href');
      if (!href || href.startsWith('#') || href.startsWith('javascript:')) {
        return;
      }

      const url = new URL(href, window.location.href);
      if (
        url.origin === window.location.origin
        && (url.pathname === fullscreenRoute || url.pathname.startsWith(`${fullscreenRoute}/`))
        && url.searchParams.get('format') !== 'feed'
        && url.searchParams.get('tmpl') !== 'component'
      ) {
        url.searchParams.set('tmpl', 'component');
        link.setAttribute('href', `${url.pathname}${url.search}${url.hash}`);
      }
    });
  };

  const activeImage = () => {
    const viewportCenter = window.innerWidth / 2;
    const candidates = Array.from(document.querySelectorAll('.pswp__img'));

    return candidates
      .filter((image) => image.complete && image.naturalWidth > 0)
      .map((image) => {
        const rect = image.getBoundingClientRect();
        return { image, distance: Math.abs(rect.left + rect.width / 2 - viewportCenter), rect };
      })
      .filter(({ rect }) => rect.width > 0 && rect.right > 0 && rect.left < window.innerWidth)
      .sort((left, right) => left.distance - right.distance)[0]?.image;
  };

  const applyRotation = (direction) => {
    const image = activeImage();
    if (!image) {
      return;
    }

    const current = Number(image.getAttribute(rotationAttribute) || 0);
    const angle = (current + direction * 90 + 360) % 360;
    image.setAttribute(rotationAttribute, String(angle));
    fitRotatedImage(image, angle);
  };

  const fitRotatedImage = (image, angle) => {
    const width = parseFloat(image.style.width) || image.naturalWidth;
    const height = parseFloat(image.style.height) || image.naturalHeight;
    const photoswipe = image.closest('.pswp');
    const photoswipeRect = photoswipe?.getBoundingClientRect();
    const topBarHeight = photoswipe?.querySelector('.pswp__top-bar')?.getBoundingClientRect().height || 0;
    const captionHeight = photoswipe?.querySelector('.pswp__caption')?.getBoundingClientRect().height || 0;
    const availableWidth = Math.max(1, (photoswipeRect?.width || window.innerWidth) - 40);
    const availableHeight = Math.max(
      1,
      (photoswipeRect?.height || window.innerHeight) - topBarHeight - captionHeight - 20
    );
    const fit = angle % 180 === 0
      ? Math.min(1, availableWidth / width, availableHeight / height)
      : Math.min(
          1,
          availableWidth / height,
          availableHeight / width
        );

    image.style.rotate = `${angle}deg`;
    image.style.scale = String(Math.max(0.1, fit));
  };

  const refitActiveImage = () => {
    const image = activeImage();
    if (!image) {
      return;
    }

    const angle = Number(image.getAttribute(rotationAttribute) || 0);
    if (angle !== 0) {
      fitRotatedImage(image, angle);
    }
  };

  const addButton = (container, direction, label) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `pswp__button ${buttonClass} pswp__button--astro-rotate-${direction < 0 ? 'left' : 'right'}`;
    button.setAttribute('aria-label', label);
    button.title = label;
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      applyRotation(direction);
    });
    container.appendChild(button);
  };

  const updateCaptionToggleButton = () => {
    const photoswipe = document.querySelector('.pswp');
    const button = document.querySelector(`.${captionToggleClass}`);
    if (!button) {
      return;
    }

    const isHidden = photoswipe?.classList.contains(captionHiddenClass) || false;
    const title = isHidden ? 'Show details overlay' : 'Hide details overlay';
    button.setAttribute('aria-label', title);
    button.setAttribute('aria-pressed', isHidden ? 'true' : 'false');
    button.title = title;
  };

  const toggleCaptionOverlay = () => {
    const photoswipe = document.querySelector('.pswp');
    if (!photoswipe) {
      return;
    }

    photoswipe.classList.toggle(captionHiddenClass);
    updateCaptionToggleButton();
    refitActiveImage();
  };

  const installControls = () => {
    const topBar = document.querySelector('.pswp__top-bar');
    if (!topBar || topBar.querySelector(`.${buttonClass}`) || topBar.querySelector(`.${captionToggleClass}`)) {
      return;
    }
    const photoswipe = topBar.closest('.pswp');
    photoswipe?.classList.add(captionHiddenClass);

    addButton(topBar, -1, 'Rotate 90 degrees left');
    addButton(topBar, 1, 'Rotate 90 degrees right');
    installCompareControl();

    const captionButton = document.createElement('button');
    captionButton.type = 'button';
    captionButton.className = `pswp__button ${captionToggleClass}`;
    captionButton.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggleCaptionOverlay();
    });
    topBar.appendChild(captionButton);
    updateCaptionToggleButton();
  };

  const resetInactiveSlides = () => {
    const active = activeImage();
    document.querySelectorAll(`.pswp__img[${rotationAttribute}]`).forEach((image) => {
      if (image !== active) {
        image.removeAttribute(rotationAttribute);
        image.style.removeProperty('rotate');
        image.style.removeProperty('scale');
      }
    });
  };

  const detailImage = document.querySelector('img.pg-detail-image');
  const explicitDetailView =
    new URL(window.location.href).searchParams.get('view') === 'detail';
  const flatView =
    new URL(window.location.href).searchParams.has('astroapi_flat');
  const detailOrFlat = Boolean(detailImage) || explicitDetailView || flatView;

  if (detailOrFlat) {
    const observer = new MutationObserver(() => {
      preserveFullscreenNavigation();
      decorateGallery();
      renderFlatGallery();
      installCompareControl();
      installProcessingControls();
      installFlatDetailView();
      installControls();
      updateCaptionToggleButton();
      document.querySelectorAll('form.astro-set-main-form').forEach((form) => prepareSetMainForm(form));
    });

    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }

  document.addEventListener('click', (event) => {
    if (event.target.closest('.astro-observation-video')) {
      event.stopPropagation();
      return;
    }

    if (event.target.closest('.pswp__button--arrow--left, .pswp__button--arrow--right')) {
      window.requestAnimationFrame(resetInactiveSlides);
    }
  });

  document.addEventListener('pointerdown', (event) => {
    if (event.target.closest('.astro-observation-video')) {
      event.stopPropagation();
    }
  }, true);

  document.addEventListener('submit', (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.classList.contains('astro-set-main-form')) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    prepareSetMainForm(form);

    const button = form.querySelector('button[type="submit"]');
    if (button instanceof HTMLButtonElement) {
      button.disabled = true;
      button.textContent = 'Setting...';
    }

    fetch(form.action, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json' },
      body: new FormData(form),
    })
      .then(async (response) => {
        let result;
        try {
          result = await response.json();
        } catch {
          throw new Error(`Main image request failed (${response.status})`);
        }
        if (!response.ok || !result.success) {
          throw new Error(result.message || `Main image request failed (${response.status})`);
        }
        return result;
      })
      .then((result) => {
        const relative = String(result.relative || form.dataset.relative || '');
        if (relative) {
          const url = `/images/phocagallery/${relative.replace(/^\/+/, '')}?v=${Date.now()}`;
          document.querySelectorAll('.pswp__img').forEach((image) => {
            if (image instanceof HTMLImageElement) {
              image.src = url;
              image.removeAttribute('srcset');
            }
          });
        }

        const listItem = form.closest('li');
        form.remove();
        if (listItem) {
          listItem.parentElement?.querySelectorAll('.astro-main-image-pill').forEach((oldMain) => oldMain.remove());
          const pill = document.createElement('span');
          pill.className = 'astro-main-image-pill';
          pill.textContent = 'main';
          listItem.appendChild(pill);
        }

        window.dispatchEvent(new CustomEvent('astroapi-main-image-updated', { detail: result }));
      })
      .catch((error) => {
        window.alert(error.message);
        if (button instanceof HTMLButtonElement) {
          button.disabled = false;
          button.textContent = 'Set as main';
        }
      });
  }, true);

  window.addEventListener('resize', refitActiveImage);
  preserveFullscreenNavigation();
  decorateGallery();
  renderFlatGallery();
  installFlatDetailView();
  document.querySelectorAll('form.astro-set-main-form').forEach((form) => prepareSetMainForm(form));
  if (detailOrFlat) {
    updateImportStatus();
    window.setInterval(updateImportStatus, 5000);
  }
})();
