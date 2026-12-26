import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pymysql
from astropy.io import fits
from PIL import Image

from config import database_config, path_is_file


POLL_SECONDS = float(os.environ.get("ASTROAPI_PROCESSING_POLL_SECONDS", "5"))
WORK_ROOT = Path(os.environ.get("ASTROAPI_PROCESSING_WORK", "/srv/astrodata/processing"))
ARCHIVE_ROOT = Path(
    os.environ.get(
        "ASTROAPI_PHOCAGALLERY_ROOT",
        "/var/www/joomla/images/phocagallery",
    )
)
GRAXPERT = Path(
    os.environ.get(
        "ASTROAPI_GRAXPERT",
        str(Path(sys.executable).with_name("graxpert")),
    )
)
PHOCA_SYNC_URL = os.environ.get(
    "ASTROAPI_PHOCA_SYNC_URL",
    "http://127.0.0.1/index.php",
)
PHOCA_SYNC_SECRET = os.environ.get("ASTROAPI_PHOCA_SYNC_SECRET", "")


def get_conn():
    return pymysql.connect(
        **database_config().as_dict(),
        cursorclass=pymysql.cursors.DictCursor,
    )


def utc_now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def update_job(job_id: int, **values):
    allowed = {"status", "stage", "progress", "output_json", "error_text", "started_at", "finished_at"}
    fields = []
    params = []
    for key, value in values.items():
        if key not in allowed:
            continue
        if isinstance(value, (dict, list)):
            value = json.dumps(value, ensure_ascii=False)
        fields.append(f"`{key}`=%s")
        params.append(value)
    if not fields:
        return
    params.append(job_id)
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                f"UPDATE astroapi_processing_jobs SET {', '.join(fields)} WHERE id=%s",
                tuple(params),
            )
        conn.commit()
    finally:
        conn.close()


def claim_job():
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id, observation_id, settings_json "
                "FROM astroapi_processing_jobs "
                "WHERE status='queued' ORDER BY id ASC LIMIT 1 "
                "FOR UPDATE"
            )
            row = cur.fetchone()
            if row:
                cur.execute(
                    "UPDATE astroapi_processing_jobs "
                    "SET status='running', stage='Starting', progress=5, started_at=%s "
                    "WHERE id=%s",
                    (utc_now(), row["id"]),
                )
        conn.commit()
        return row
    finally:
        conn.close()


def reconcile_running_jobs():
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE astroapi_processing_jobs "
                "SET status='cancelled', stage='Cancelled after worker restart', "
                "progress=0, finished_at=%s "
                "WHERE status='running'",
                (utc_now(),),
            )
        conn.commit()
    finally:
        conn.close()


def source_file(observation_id: int):
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT file_path, file_name, file_type "
                "FROM observation_files "
                "WHERE observation_id=%s "
                "AND file_type IN ('STACK','FITS','FIT','TIFF','TIF') "
                "AND file_type!='AI' "
                "ORDER BY "
                "CASE WHEN file_type='FITS' THEN 0 "
                "WHEN file_type='FIT' THEN 1 "
                "WHEN file_type='STACK' THEN 2 ELSE 3 END,"
                "id DESC",
                (observation_id,),
            )
            rows = cur.fetchall()
    finally:
        conn.close()

    for row in rows:
        path = Path(str(row["file_path"]))
        if path_is_file(path):
            return path
    raise RuntimeError("No STACK/FITS/TIFF source file found")


def display_source_file(observation_id: int):
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT file_path "
                "FROM observation_files "
                "WHERE observation_id=%s "
                "AND file_type!='AI' "
                "AND LOWER(file_path) LIKE '%%.jpg' "
                "ORDER BY "
                "CASE WHEN file_type='STACK' THEN 0 ELSE 1 END,"
                "id DESC",
                (observation_id,),
            )
            rows = cur.fetchall()
    finally:
        conn.close()

    for row in rows:
        path = Path(str(row["file_path"]))
        if path_is_file(path):
            return path
    return None


def run_graxpert(input_path: Path, output_path: Path, operation: str):
    update_stage = "Background extraction" if operation == "background-extraction" else "AI denoising"
    progress = 25 if operation == "background-extraction" else 55
    return subprocess.run(
        [
            str(GRAXPERT),
            str(input_path),
            "-cmd",
            operation,
            "-gpu",
            "false",
            "-output",
            str(output_path),
        ],
        check=True,
        capture_output=True,
        text=True,
        timeout=3600,
    )


def blend_with_original(original_path: Path, processed_path: Path, output_path: Path, strength: float = 0.10):
    with fits.open(original_path, memmap=False) as original_hdul:
        original_data = original_hdul[0].data
        original_header = original_hdul[0].header.copy()
        if original_data is None:
            original_data = next(
                (hdul_item.data for hdul_item in original_hdul if hdul_item.data is not None),
                None,
            )
    with fits.open(processed_path, memmap=False) as processed_hdul:
        processed_data = processed_hdul[0].data
        if processed_data is None:
            processed_data = next(
                (hdul_item.data for hdul_item in processed_hdul if hdul_item.data is not None),
                None,
            )

    if original_data is None or processed_data is None:
        raise RuntimeError("Could not blend original and processed FITS")

    original_array = np.asarray(original_data, dtype=np.float64)
    processed_array = np.asarray(processed_data, dtype=np.float64)
    if original_array.shape != processed_array.shape:
        raise RuntimeError(
            f"Cannot blend mismatched FITS shapes: {original_array.shape} / {processed_array.shape}"
        )

    blended = original_array * (1.0 - strength) + processed_array * strength
    fits.PrimaryHDU(blended.astype(np.float32), header=original_header).writeto(
        output_path,
        overwrite=True,
    )


def stretch_preview(fits_path: Path, png_path: Path, reference_image_path: Path | None = None):
    with fits.open(fits_path, memmap=False) as hdul:
        data = hdul[0].data
        if data is None:
            for hdul_item in hdul:
                if getattr(hdul_item, "data", None) is not None:
                    data = hdul_item.data
                    break
        if data is None:
            raise RuntimeError("FITS file contains no image data")

    data = np.asarray(data, dtype=np.float64)
    if data.ndim == 3:
        if data.shape[0] in (3, 4):
            data = np.moveaxis(data, 0, -1)
        if data.shape[-1] == 4:
            data = data[..., :3]

    if data.ndim == 2:
        rgb = np.stack([data, data, data], axis=-1)
    elif data.ndim == 3 and data.shape[-1] == 3:
        rgb = data
    else:
        raise RuntimeError(f"Unsupported FITS image shape: {data.shape}")

    rgb = np.nan_to_num(rgb, nan=0.0, posinf=0.0, neginf=0.0)
    stretched = np.zeros_like(rgb)
    reference_rgb = None
    if reference_image_path is not None and path_is_file(reference_image_path):
        with Image.open(reference_image_path).convert("RGB") as reference:
            reference_rgb = np.asarray(reference.resize((rgb.shape[1], rgb.shape[0])), dtype=np.float64)

    for channel in range(rgb.shape[-1]):
        plane = rgb[..., channel]
        finite = plane[np.isfinite(plane)]
        if finite.size == 0:
            continue
        low = float(np.percentile(finite, 1.0))
        high = float(np.percentile(finite, 99.5))
        if high <= low:
            high = low + 1.0
        normalized = np.clip((plane - low) / (high - low), 0.0, 1.0)
        if reference_rgb is not None:
            target = reference_rgb[..., channel]
            target_low = float(np.percentile(target, 1.0))
            target_high = float(np.percentile(target, 99.5))
            if target_high <= target_low:
                target_high = target_low + 1.0
            stretched[..., channel] = target_low + normalized * (target_high - target_low)
        else:
            stretched[..., channel] = np.power(normalized, 2.2) * 255.0
    stretched = np.clip(stretched, 0.0, 255.0)
    rgb8 = np.rint(stretched).astype(np.uint8)
    Image.fromarray(rgb8, mode="RGB").save(png_path, format="PNG", optimize=True)


def insert_file(observation_id: int, file_type: str, file_name: str, file_path: Path):
    conn = get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id FROM observation_files "
                "WHERE observation_id=%s AND file_name=%s",
                (observation_id, file_name),
            )
            existing = cur.fetchone()
            if existing:
                cur.execute(
                    "UPDATE observation_files SET file_type=%s, file_path=%s "
                    "WHERE id=%s",
                    (file_type, str(file_path), existing["id"]),
                )
            else:
                cur.execute(
                    "INSERT INTO observation_files "
                    "(observation_id, file_type, file_name, file_path) "
                    "VALUES (%s,%s,%s,%s)",
                    (observation_id, file_type, file_name, str(file_path)),
                )
        conn.commit()
    finally:
        conn.close()


def trigger_phoca_sync():
    subprocess.run(
        [
            "php",
            "/var/www/joomla/modules/mod_astroapi/tools/sync_phoca.php",
            "--reclassify",
        ],
        check=True,
        capture_output=True,
        text=True,
        timeout=600,
    )


def process_job(job):
    job_id = int(job["id"])
    observation_id = int(job["observation_id"])
    settings = job.get("settings_json")
    if isinstance(settings, str):
        settings = json.loads(settings)
    settings = settings if isinstance(settings, dict) else {}

    work = WORK_ROOT / str(observation_id) / str(job_id)
    work.mkdir(parents=True, exist_ok=True)

    source = source_file(observation_id)
    work_input = work / ("input" + source.suffix)
    shutil.copy2(source, work_input)

    current = work_input
    if settings.get("background_extraction", False):
        update_job(job_id, stage="Background extraction", progress=25)
        bg_output = work / "background-extracted.fits"
        run_graxpert(current, bg_output, "background-extraction")
        blended_output = work / "subtle-background-extracted.fits"
        blend_with_original(source, bg_output, blended_output, strength=0.10)
        current = blended_output

    if settings.get("denoise", False):
        update_job(job_id, stage="AI denoising", progress=55)
        denoise_output = work / "denoised.fits"
        run_graxpert(current, denoise_output, "denoising")
        current = denoise_output

    update_job(job_id, stage="Preparing FITS and preview", progress=75)
    final_hash = hashlib.sha256(current.read_bytes()).hexdigest()[:12]
    base_name = source.stem.replace(" ", "-")
    base_name = "".join(
        char.lower() if char.isalnum() or char in "-_" else "-"
        for char in base_name
    ).strip("-")
    base_name = f"{base_name}-astroai-{final_hash}"

    archive_dir = ARCHIVE_ROOT / "astroapi-media" / str(observation_id)
    archive_dir.mkdir(parents=True, exist_ok=True)
    final_fits = archive_dir / f"{base_name}.fit"
    final_png = archive_dir / f"{base_name}.png"
    shutil.copy2(current, final_fits)
    reference_source = display_source_file(observation_id)
    stretch_preview(final_fits, final_png, reference_source)

    insert_file(observation_id, "AI", final_fits.name, final_fits)
    insert_file(observation_id, "AI", final_png.name, final_png)

    update_job(job_id, stage="Refreshing gallery", progress=90)
    trigger_phoca_sync()

    update_job(
        job_id,
        status="completed",
        stage="Completed",
        progress=100,
        finished_at=utc_now(),
        output_json={
            "fits": str(final_fits),
            "png": str(final_png),
            "source": str(source),
        },
    )


def main():
    WORK_ROOT.mkdir(parents=True, exist_ok=True)
    reconcile_running_jobs()
    print(
        f"AstroAPI processing worker started; poll={POLL_SECONDS:g}s",
        flush=True,
    )
    while True:
        try:
            job = claim_job()
            if job:
                process_job(job)
            else:
                time.sleep(POLL_SECONDS)
        except Exception as error:
            job_id = job["id"] if "job" in locals() and job else None
            if job_id:
                update_job(
                    job_id,
                    status="failed",
                    stage="Failed",
                    progress=0,
                    error_text=str(error),
                    finished_at=utc_now(),
                )
                job = None
            print(f"Processing worker error: {error}", flush=True)
            time.sleep(POLL_SECONDS)


if __name__ == "__main__":
    main()
