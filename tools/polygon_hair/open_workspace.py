"""Enable the hair panel for this Blender session and select the scene's guide set."""
from pathlib import Path
import sys

import bpy

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import polygon_hair

if not hasattr(bpy.types.Scene, "polygon_hair"):
    polygon_hair.register()

group = polygon_hair.active_set(bpy.context)
if group:
    bpy.context.scene.polygon_hair.guide_set = group


def show_panel():
    for area in bpy.context.screen.areas:
        if area.type == "VIEW_3D":
            area.spaces.active.show_region_ui = True
            for region in area.regions:
                if region.type == "UI" and hasattr(region, "active_panel_category"):
                    try:
                        region.active_panel_category = "AniCharacter"
                    except (AttributeError, RuntimeError):
                        pass
    return None


if not bpy.app.background:
    bpy.app.timers.register(show_panel, first_interval=0.4)
