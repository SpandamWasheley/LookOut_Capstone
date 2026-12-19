"""Build the TensorRT engine for improper disposal's stage-2 (YOLO-World) bag
check, and place it where watch_disposal --engine (and the Run Detection
page's PyTorch/TensorRT toggle) expects to find it:

    python manage.py export_disposal_engine

A one-time, per-machine step -- not run automatically on the detector's hot
path, for the same reason core/views.py never auto-builds merged_v2.engine:
the export itself can take minutes, and a `.engine` is tied to this exact
GPU + driver + TensorRT version, so it is not something to rebuild on every
run the way the portable `.pt` prompt cache is. Re-run this whenever PROMPTS
or REJECT change in core/vision/disposal.py -- the output path is keyed to
their fingerprint, same as the `.pt` cache, so an edit there simply makes
this command produce a new file rather than silently reusing a stale one.

Requires a CUDA GPU and the `tensorrt` package; raises as a plain
CommandError otherwise; `--imgsz` must match what watch_disposal actually
calls predict() with (see disposal.confirm's own imgsz=640 default) or the
baked engine will mismatch at inference time.
"""
import time

from django.core.management.base import BaseCommand, CommandError

from core.vision import disposal


class Command(BaseCommand):
    help = "Export improper disposal's YOLO-World bag check to a TensorRT engine."

    def add_arguments(self, parser):
        parser.add_argument(
            "--model", default=disposal.DEFAULT_WORLD_MODEL,
            help="Base YOLO-World weights to bake and export (default: %(default)s).",
        )
        parser.add_argument(
            "--imgsz", type=int, default=640,
            help="Must match the imgsz confirm() calls predict() with (default: 640).",
        )

    def handle(self, *args, **options):
        weights = options["model"]
        existing = disposal.engine_cache_path(weights)
        if existing.exists():
            self.stdout.write(self.style.WARNING(
                f"{existing.name} already exists and will be overwritten."))

        started = time.perf_counter()
        try:
            target = disposal.export_world_engine(
                weights, log=lambda msg: self.stdout.write(f"  {msg}"),
                imgsz=options["imgsz"])
        except Exception as exc:                                    # noqa: BLE001
            raise CommandError(
                f"Export failed ({exc}). This needs a CUDA GPU and the "
                "`tensorrt` package installed in this environment.")

        self.stdout.write(self.style.SUCCESS(
            f"\nWrote {target} in {time.perf_counter() - started:.1f}s. "
            "watch_disposal --engine (and the TensorRT toggle on Run "
            "Detection) will use it from here."))
