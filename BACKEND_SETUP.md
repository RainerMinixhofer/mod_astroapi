# AstroAPI backend operations

## Layout

```text
backend/
  api.py
  import_fits.py
  inbox_watchdog.py
  processing_worker.py
  requirements.txt
  requirements-processing.txt
  requirements-python314.lock
```

Python environment:

```text
/var/www/joomla/modules/mod_astroapi/venv314
```

The migrated server uses `venv314`; fresh installations use `venv` with
Python 3.14. Substitute that path in the commands below for a fresh installation.

## Services

- `astroapi.service`: FastAPI on `http://localhost:8010`
- `astroimport-watchdog.service`: monitors `/srv/astrodata/inbox`
- `astroapi-processing.service`: local FITS/PNG processing and CPU AI denoising
- `astroimport.timer`: obsolete and disabled

```bash
systemctl status astroapi.service
systemctl status astroimport-watchdog.service
systemctl status astroapi-processing.service
journalctl -u astroapi.service -f
journalctl -u astroimport-watchdog.service -f
journalctl -u astroapi-processing.service -f
```

The watchdog polls every 2 seconds, requires 60 seconds without a file
change, and verifies the snapshot for another 5 seconds before importing.
Adjust with `ASTROAPI_POLL_SECONDS`, `ASTROAPI_QUIET_SECONDS`, and
`ASTROAPI_VERIFY_SECONDS`.

The Phoca callback credential is stored in `/etc/astroapi-phoca-sync.env`
and must match the Joomla plugin's `sync_secret`.

## AstroInbox

The Inbox mirrors the active Phoca category tree. Rebuild it after category
changes:

```bash
php tools/create_astroapi_inbox_tree.php
```

Internal state is stored in `.status/`:

- `astroapi_import_status.json`
- `astroapi_imported_snapshot.json`
- `phoca_categories.json`

`.status/` is protected and ignored during observation detection and cleanup.

Files can be placed:

- in an exact Phoca category path
- in a Seestar object folder such as `/srv/astrodata/inbox/C30/`
- in the Inbox root when automatic classification is acceptable

All files with the same timestamp are grouped into one observation. The import
uses this precedence: filename timestamp, FITS `DATE-OBS`, image EXIF, video
creation metadata, filesystem timestamp.

## Manual import

```bash
venv314/bin/python backend/import_fits.py --dry-run
venv314/bin/python backend/import_fits.py
```

The dry run reports whether each group restores an existing observation or
creates a new one.

Existing observations are matched first by exact archived filename, then by
observation key and timestamp. Files can therefore be restored from a single
flat directory.

## Classification metadata

Supported FITS headers:

```text
OBJECT
TARGETTYPE / OBJTYPE
OBJCLASS
PHOCACAT
PROJECT
TELESCOP
INSTRUME
DATE-OBS
```

`PHOCACAT` may contain a slash-separated Phoca path:

```text
Deep Sky Objects/Nebulae/Planetary Nebulae
```

Recognized project/processing formats include PixInsight XISF/project files,
AutoStakkert `.as3`, PIPP `.psf`, DeepSkyStacker `.dss`, RegiStax `.rgpj/.r6`,
WinJUPOS `.wjp/.wjp2`, Siril `.sir/.siril`, metadata, FITS, raw camera, SER,
AVI/MOV, and MP4/WebM.

## Permanent media archive

Before Inbox cleanup, every observation file is streamed into:

```text
/var/www/joomla/images/phocagallery/astroapi-media/<observation-id>/
```

Filenames include a content hash. AstroAPI database rows point to these
archive files, and Phoca file-list entries become download links. MP4/WebM is
also embedded in the Phoca lightbox. Raw AVI/MOV is downloadable.

Inbox cleanup is refused unless every required file has a verified Joomla
archive copy.

## Phoca status and filters

The frontend status shows the current watchdog/import phase, files, pending
observations, and `new/existing` counts during active import.

The classification dropdown filters globally by Phoca tags:

- `Unclassified`
- `Needs_Manual_Classification`
- `Classification_Structured`
- `Classification_Manual`

## Maintenance

```bash
# Verify services
curl -sS http://localhost:8010/
curl -sS http://localhost:8010/import-status

# Refresh categories and covers
php tools/install_phoca_categories.php --apply
tools/update_category_thumbnails.sh

# Check Python syntax
venv314/bin/python -m py_compile backend/api.py backend/import_fits.py backend/inbox_watchdog.py backend/processing_worker.py
```

Database credentials are loaded from environment variables and restricted
environment files; do not commit them.

## Image processing

Joomla proxies processing requests to the local API:

| Endpoint | Purpose |
| --- | --- |
| `POST /processing/<observation-id>/start` | Queue an observation with `background_extraction` and `denoise` settings |
| `GET /processing/<observation-id>` | Latest job, active state, queue position, running-job context, elapsed seconds and subprocess activity |
| `GET /processing` | Most recent 100 jobs |

The start endpoint accepts loopback requests only and rejects a second active
job for the same observation. Use the frontend rather than exposing that
endpoint publicly.

The single worker polls every five seconds and processes jobs in ID order:

1. Choose an existing FITS/FIT source before STACK/TIFF alternatives and copy
   it into the job's working directory.
2. Optionally run GraXpert background extraction and blend its result at 10%.
3. Optionally run GraXpert CPU AI denoising.
4. Archive the resulting `.fit` and export an 8-bit RGB `.png` preview.
5. Register both as AI files, run Phoca synchronization, and mark the job complete.

Both optional AI operations default to false. A STACK/TIFF fallback is still
allowed by source selection; this is not a strict FITS-only pipeline, and
generation requires a source that the FITS export stages can read.

The PNG exporter stretches each channel using percentiles. When an original
JPEG is available, it maps the FITS percentile range to that JPEG's range; this
is not full histogram matching or photometric calibration. No automatic
quality gate rejects poor enhancement results, and the gradient blend does not
yet validate matching numeric scales between original and processed FITS.
Keep originals and compare results before selecting an AI image as main.

Working files default to `/srv/astrodata/processing/<observation-id>/<job-id>/`.
Outputs are archived under `images/phocagallery/astroapi-media/<observation-id>/`.
Completed jobs record `fits`, `png`, and `source` in `output_json`.

Worker configuration:

| Variable | Default |
| --- | --- |
| `ASTROAPI_PROCESSING_POLL_SECONDS` | `5` |
| `ASTROAPI_PROCESSING_WORK` | `/srv/astrodata/processing` |
| `ASTROAPI_PHOCAGALLERY_ROOT` | `/var/www/joomla/images/phocagallery` |
| `ASTROAPI_GRAXPERT` | `graxpert` beside the worker's Python interpreter |

GraXpert models are cached in the service user's application-data directory,
normally `~/.local/share/GraXpert/` on Linux. Model availability is separate
from installing Python packages. The API's subprocess detection currently
assumes the default processing directory; changing the work-root variable
alone does not update that detector.

Progress values (including the denoising stage's 55%) are milestones, not live
inference percentages. The frontend supplements them with elapsed time and
subprocess activity. The worker captures subprocess output and imposes a
one-hour GraXpert timeout; it does not stream model progress to the browser.

Run only one worker. On startup it cancels any database jobs still marked
running, so wait for idle processing before restarting services. The existing
worker/watchdog units require the API: stopping it can also stop them.

## Python 3.14 migration

Use standard CPython 3.14, not the free-threaded build. Keep the existing
`venv` intact for rollback; do not run the fresh installer on an old environment.
The processing requirements include the current GraXpert prerelease deliberately,
to preserve the deployed CLI and models.

### 1. Prepare and validate

From the module root:

```bash
python3.14 -m venv venv314
venv314/bin/python -m pip install -r backend/requirements-python314.lock
venv314/bin/python -m pip check
PYTHONPATH=backend venv314/bin/python -m unittest discover -s backend/tests -v
venv314/bin/graxpert --help
```

The lock records the complete tested Linux environment. The two requirements
manifests declare direct API/worker dependencies; regenerate the lock only after
revalidating dependency updates.
Filesystem checks deliberately preserve permission errors instead of treating
unreadable configuration or media as missing under Python 3.14.

Before switching, run a second API on a loopback-only test port (for example
8011). Verify `/`, `/openapi.json`, `/objects?include_uploaded=true`,
`/observation/<id>`, `/stack/<id>`, and `/processing/<id>`. API startup checks
the existing schema; do not run it against an unmigrated production database
as a read-only test.

Use a temporary copy of an original FITS file to validate importer `--dry-run`,
PNG export, and a real GraXpert CPU denoising operation. Keep test output out of
the gallery and processing queue. Reuse the locally cached model and isolate
GraXpert's configuration so validation does not overwrite production preferences.
Inference completion and valid output do not prove improved visual quality.

Migration validation completed on the current server:

- six focused regression tests and installer payload checks passed;
- the checked API responses matched the previous Python 3.12 environment;
- an original FITS passed importer dry-run and PNG export;
- full-frame 1080 x 1920 CPU denoising with cached model 3.0.2 completed in
  approximately 324 seconds, followed by valid FITS/PNG output;
- original media remained unchanged, and service rollback was exercised.

### 2. Switch services

Wait until `/processing` has no queued/running jobs and `/import-status` reports
an idle watcher with zero files. Stop the watcher and processing worker **before**
the API: they currently require the API, so restarting it can interrupt work.

Back up existing unit files and drop-ins. Add a dedicated `python314.conf`
drop-in for each service using `sudo -A systemctl edit` or equivalent:

```ini
[Service]
ExecStart=
ExecStart=/var/www/joomla/modules/mod_astroapi/venv314/bin/python -m uvicorn api:app --host 0.0.0.0 --port 8010
```

For the worker and watcher, replace the command after `python` with
`processing_worker.py` and `inbox_watchdog.py`, respectively. Preserve each
unit's existing network binding, environment files, user and group.
GraXpert defaults to the executable beside the worker's interpreter;
an explicit `ASTROAPI_GRAXPERT` override must point to the new environment.

```bash
sudo -A systemctl stop astroimport-watchdog.service astroapi-processing.service
sudo -A systemctl stop astroapi.service
# Install the backed-up, reviewed drop-ins here.
sudo -A systemctl daemon-reload
sudo -A systemctl start astroapi.service
curl --fail http://127.0.0.1:8010/
sudo -A systemctl start astroapi-processing.service astroimport-watchdog.service
systemctl is-active astroapi.service astroapi-processing.service astroimport-watchdog.service
```

Check endpoint responses and logs after restarting. Confirm each running process
uses `venv314/bin/python`; changing the system Python alone does not migrate a
virtual environment.
Inspect the executable with `sudo -A readlink -e /proc/<MainPID>/exe` when service
permissions prevent reading that link as the interactive user.

The current deployment uses dedicated `python314.conf` drop-ins for all three
services. Original unit backups are retained at
`/etc/astroapi/python314-backup-20261227/`, and the original `venv` is intact.

### 3. Roll back

Stop the watcher and worker, then the API. Remove only the migration's
`python314.conf` drop-ins (or restore previous versions if they existed), reload
systemd, and start the API followed by the worker and watcher. The original
`venv` and media remain unchanged. Do not discard it until the migrated services
have been observed working with normal imports and processing jobs.
