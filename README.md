# mod_astroapi

Joomla 6 module and synchronization tooling for publishing AstroAPI
observations through Phoca Gallery.

## Components

- `backend/api.py`: FastAPI service on port 8010
- `backend/import_fits.py`: imports and groups files from AstroInbox
- `backend/inbox_watchdog.py`: watches AstroInbox and triggers import/sync
- `backend/processing_worker.py`: queued local GraXpert processing and FITS/PNG export
- `backend/requirements-python314.lock`: validated Python 3.14 dependency versions
- `extensions/plg_system_astroapi_phoca_sync/`: Phoca synchronization plugin
- `categories.md`: category tree and category-cover image sources
- `tools/`: category, thumbnail, and Inbox maintenance commands

## Current workflow

1. Copy an observation into `/srv/astrodata/inbox/`.
2. Optionally place it below a mirrored Phoca category path.
3. The watchdog waits until uploads are stable.
4. AstroAPI groups files by timestamp and classifies the observation.
5. The Phoca plugin stores the image, metadata, tags, and all original files.
6. Phoca renders the observation, downloads, SIMBAD link, status filter, and
   browser-playable MP4/WebM video.
7. Source files are removed from Inbox only after durable Joomla archival.

Flat Seestar `MyWorks` folders are supported. Their target name is read from
the folder and normalized through SIMBAD/Caldwell mappings.

## Gallery views and image selection

- **Astronomy Observations** retains the category gallery and PhotoSwipe viewer.
- **All Observations** provides a flat, paginated list. Its detail links carry
  ordering and position context for Previous/Next navigation.
- Direct observation details default to a viewport-fitted image, with a
  **Fit/Large** toggle and an **All Observations** link. This is a custom detail
  toolbar, not a replacement PhotoSwipe viewer.
- Detail overlays show available Seestar stack metadata, classification and
  total integration time as `HH:MM:SS`; overlays are hidden by default.
- **Set as main** selects an eligible STACK or AI image for Phoca Gallery.
  AJAX forms receive the current Joomla token at runtime, rather than storing
  expiring tokens in synchronized descriptions.

The backend `/stack/<observation-id>` preview selects the largest displayable
file by byte size. It does not score visual quality or interpret filenames as
quality rankings. Use the gallery's manual main-image selection when the
preferred file is not the largest.

## Local image processing

In an observation's direct detail view:

1. Optionally enable **Subtle AI gradient removal (10%)** or **AI denoising**.
2. Press **Generate improved image** to queue processing on the Joomla server.
3. Watch the processing stage and elapsed time. Queued jobs show their queue
   position; AI denoising reports whether the subprocess is preparing or running.
4. Use **Hold: Original** to see the original while pressed and the updated
   image when released.

The worker prefers original FITS input, optionally runs GraXpert on the CPU,
then archives a FITS result and an 8-bit RGB PNG preview and refreshes Phoca.
Both AI options default to off. Without them, generation exports a display
preview rather than performing AI enhancement. Original media are retained.

Progress percentages are stage markers, not inference completion percentages.
CPU denoising can take several minutes. Processing controls are initialized on
direct details rather than polled for every category tile.

The current pipeline does not guarantee better visual quality: it has no
automatic quality-rejection gate or photometric color calibration. Background
blending and preview stretching still need image-quality validation. See
[backend processing details](BACKEND_SETUP.md#image-processing).

## Classification

Priority order:

1. Explicit `PHOCACAT` / `phoca_category`
2. `OBJCLASS` / `object_class`
3. `TARGETTYPE` / `OBJTYPE` / `target_type`
4. FITS target/name matching and catalog lookup
5. Safe `Mixed Deep Sky Fields` fallback

Tags include year, equipment, project, and classification state. Phoca's
classification dropdown can show:

- Unclassified
- Needs Manual Classification
- Classification Structured
- Classification Manual

## Operations

```bash
# Rebuild the Inbox category tree
php tools/create_astroapi_inbox_tree.php

# Refresh covers from categories.md
tools/update_category_thumbnails.sh

# Dry-run a flat or categorized restore
venv314/bin/python backend/import_fits.py --dry-run
```

The migrated server uses Python 3.14 in `venv314`; fresh installations use
`venv`. See [the migration and rollback procedure](BACKEND_SETUP.md#python-314-migration).

Services:

```bash
systemctl status astroapi.service
systemctl status astroimport-watchdog.service
systemctl status astroapi-processing.service
journalctl -u astroapi.service -f
journalctl -u astroimport-watchdog.service -f
journalctl -u astroapi-processing.service -f
```

The legacy 15-minute `astroimport.timer` is disabled.

## Storage

All observation files are archived before Inbox cleanup:

```text
/var/www/joomla/images/phocagallery/astroapi-media/<observation-id>/
```

Phoca file-list entries are download links. MP4/WebM is also playable directly
in the observation lightbox; raw AVI/MOV remains downloadable.

AstroInbox status files live in:

```text
/srv/astrodata/inbox/.status/
```

They are internal and excluded from observation/category detection.

## Joomla configuration

- AstroAPI URL: `http://localhost:8010`
- Phoca sync plugin: `plg_system_astroapi_phoca_sync`
- Sync requests require the configured `sync_secret`
- Phoca tag links: category-by-tag/search outcome

For a fresh Ubuntu/Joomla/Phoca installation, use
[install/README.md](install/README.md). The installer contains self-contained
Joomla module/plugin payloads, systemd units, database schema, and payload
validation.

See [BACKEND_SETUP.md](BACKEND_SETUP.md) for service and maintenance details.
