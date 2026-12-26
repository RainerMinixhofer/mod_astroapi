import asyncio
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import numpy as np
import httpx
from astropy.io import fits
from PIL import Image

import api
import processing_worker
from config import load_environment_file, path_is_file


class MigrationTests(unittest.TestCase):
    def test_environment_permission_error_is_not_silently_ignored(self):
        with patch.object(Path, "stat", side_effect=PermissionError("unreadable")):
            with self.assertRaises(PermissionError):
                load_environment_file(Path("/unreadable.env"))

    def test_missing_environment_and_directory_are_skipped(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.assertFalse(path_is_file(root))
            load_environment_file(root)
            load_environment_file(root / "missing.env")

    def test_environment_preserves_existing_values(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "test.env"
            path.write_text("MIGRATION_TEST=from-file\nMIGRATION_QUOTED='a b'\n")
            with patch.dict(os.environ, {"MIGRATION_TEST": "existing"}):
                load_environment_file(path)
                self.assertEqual(os.environ["MIGRATION_TEST"], "existing")
                self.assertEqual(os.environ["MIGRATION_QUOTED"], "a b")

    def test_inaccessible_fits_does_not_fall_back_to_another_source(self):
        connection = MagicMock()
        cursor = connection.cursor.return_value.__enter__.return_value
        cursor.fetchall.return_value = [
            {"file_path": "/unreadable.fit"},
            {"file_path": "/fallback.jpg"},
        ]
        with patch.object(processing_worker, "get_conn", return_value=connection):
            with patch.object(Path, "stat", side_effect=PermissionError("unreadable")):
                with self.assertRaises(PermissionError):
                    processing_worker.source_file(1)
        connection.close.assert_called_once()

    def test_fits_to_png_export(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for shape, expected_size in [((32, 48), (48, 32)), ((3, 32, 48), (48, 32))]:
                with self.subTest(shape=shape):
                    data = np.linspace(0.0, 1.0, np.prod(shape), dtype=np.float32).reshape(shape)
                    source = root / "input.fit"
                    output = root / "output.png"
                    fits.PrimaryHDU(data).writeto(source, overwrite=True)
                    processing_worker.stretch_preview(source, output)
                    with Image.open(output) as image:
                        self.assertEqual(image.format, "PNG")
                        self.assertEqual(image.mode, "RGB")
                        self.assertEqual(image.size, expected_size)
                        self.assertGreater(np.asarray(image).std(), 0)

    def test_api_openapi_resolves_annotations(self):
        async def request():
            transport = httpx.ASGITransport(app=api.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                return await client.get("/openapi.json")

        response = asyncio.run(request())
        self.assertEqual(response.status_code, 200)
        self.assertIn("/processing/{obs_id}", response.json()["paths"])


if __name__ == "__main__":
    unittest.main()
