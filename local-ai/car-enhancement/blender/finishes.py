"""Conservative material edits. Only constants change, never texture/UV links."""
import re

import bpy
import numpy as np


RULES = [
    ("Decal", r"decal|logo|sponsor|numberplate|lettering|sticker"),
    ("Rain", r"rain(lamp|light)"),
    ("Brake", r"(brake|tail|rear|stop)(lamp|light)|redled"),
    ("Headlight", r"(head|front|running)(lamp|light)|drl"),
    ("Indicator", r"indicator|turnsignal|blinker"),
    ("Glass", r"glass|windshield|windscreen|window|lens"),
    ("Interior", r"cockpit|dashboard|steering|interior|seat|rollcage"),
    ("Caliper", r"cal[il]?iper|calliper|brembo"),
    ("Rotor", r"rotor|(?<![a-z])dis[ck]s?(?![a-z])"),
    ("Rim", r"(?<!t)rim|spoke|centerlock|centrelock|wheelnut|alloy|hub"),
    ("Tire", r"t[yi]re|slick|sidewall|pneu"),
    ("Carbon", r"carbon|cfrp"),
    ("Trim", r"trim|plastic|diffuser|splitter|grille|rubber|seal"),
    ("Metal", r"metal(?!lic)|chrome|aluminium|exhaust|steel"),
    ("Paint", r"paint|body|bonnet|hood|shell|livery|fender|doorpanel"),
]
GROUPS = {
    "tires": {"Tire", "Rim", "Rotor", "Caliper"},
    "paint": {"Carbon", "Trim", "Metal", "Paint"},
    "glass": {"Glass", "Interior"},
    "lights": {"Brake", "Headlight", "Rain", "Indicator"},
}
COLORS = {"Brake": (1, .003, .002), "Rain": (1, .015, .003),
          "Headlight": (.81, .91, 1), "Indicator": (1, .3, .01)}


def role(name):
    token = re.sub("[^a-z]", "", name.lower())
    return next((kind for kind, pattern in RULES if re.search(pattern, token)), None)


def classify():
    """Resolve a material once per role. Keep unrelated users of shared materials isolated."""
    resolved = {}
    for obj in list(bpy.context.scene.objects):
        if obj.type != "MESH" or not obj.data.polygons:
            continue
        slots = obj.data.materials
        indices = np.empty(len(obj.data.polygons), dtype=np.int32)
        obj.data.polygons.foreach_get("material_index", indices)
        for index in np.unique(indices):
            material = slots[index] if index < len(slots) else None
            kind = role(material.name) if material else None
            if not kind and len(slots) <= 1:
                kind = role(obj.name)
            if not kind or kind == "Decal":
                continue
            resolved.setdefault((material, kind), []).append((obj, int(index)))
    return resolved


def linear(hex_code):
    def convert(s):
        value = int(s, 16) / 255
        return value / 12.92 if value <= .04045 else ((value + .055) / 1.055)**2.4
    return tuple(convert(hex_code[i:i+2]) for i in (1, 3, 5)) + (1,)


def tune(shader, kind, s, interior):
    def set_value(key, value):
        if not shader.inputs[key].is_linked:
            shader.inputs[key].default_value = value

    def finish(metallic, roughness, coat=0, coat_roughness=.2):
        set_value("Metallic", metallic)
        set_value("Roughness", roughness)
        set_value("Coat Weight", coat)
        set_value("Coat Roughness", coat_roughness)

    if kind == "Paint":
        finish(s["metallic"], s["roughness"], s["clearcoat"], s["clearcoatRoughness"])
        set_value("Specular IOR Level", s["reflections"] * .625)
        if s.get("baseColor"):
            set_value("Base Color", linear(s["baseColor"]))
    elif kind == "Carbon":
        finish(.12, .43 - .17 * s["carbon"], .65 * s["carbon"])
    elif kind == "Trim":
        finish(.02, .56)
    elif kind == "Metal":
        finish(.92, .26)
    elif kind == "Tire":
        wear = s.get("tireWear", 0)
        finish(0, .71 + .13 * wear)
        rubber = .025 + .018 * wear
        set_value("Base Color", (rubber, rubber, rubber * 1.04, 1))
    elif kind == "Rim":
        finish(.78, .27, .24)
    elif kind == "Rotor":
        finish(.74, .39)
    elif kind == "Caliper":
        finish(.34, .34, .32)
    elif kind == "Glass":
        finish(.06, .12, .45, .09)
        set_value("IOR", 1.5)
        set_value("Transmission Weight", 0)
        alpha = .17 + .65 * s["tint"]
        set_value("Alpha", alpha if interior else max(.83, alpha))
    elif kind == "Interior":
        finish(.06, .68)
    elif kind in COLORS:
        finish(.14, .17, .48)
        set_value("Emission Color", (*COLORS[kind], 1))
        set_value("Emission Strength", .12 if kind == "Brake" else .025)


def enhance(agent, settings, resolved, warnings):
    interior = any(kind == "Interior" for _, kind in resolved)
    changes = []
    for (original, kind), uses in resolved.items():
        if kind not in GROUPS[agent] or (kind == "Interior" and not settings["interior"]):
            continue
        name = original.name if original else "Default"
        mat = original.copy() if original else bpy.data.materials.new(name)
        shader = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if not shader:
            warnings.append(f"{name}: preserved non-Principled shader")
            bpy.data.materials.remove(mat)
            continue
        mat.name = f"RC_{kind}_{name}"
        tune(shader, kind, settings, interior)
        if kind == "Glass":
            mat.surface_render_method = "BLENDED"
        for obj, index in uses:
            if obj.data.users > 1:
                obj.data = obj.data.copy()
            slots = obj.data.materials
            if index == len(slots):
                slots.append(mat)
            else:
                slots[index] = mat
        changes.append(dict(name=mat.name, source=name, role=kind, users=len(uses)))
    if agent == "lights":
        for kind in ("Headlight", "Brake"):
            if not any(item["role"] == kind for item in changes):
                warnings.append(f"No dedicated {kind} material identified. Check light assignments.")
    if agent == "glass" and not interior and changes:
        warnings.append("No named interior. Kept windows dark to avoid exposing an empty cabin.")
    if not changes:
        warnings.append(f"No confident {agent} material matches. Review mesh and material names.")
    return changes
