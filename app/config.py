"""Local configuration files (habits, training plan).

Each file is looked up as <LIFEOS_CONFIG>/<name>.json first (your own, gitignored), then falls back to the
committed sample config/<name>.example.json.
"""
import json
import os

REPO_CONFIG = os.path.join(os.path.dirname(__file__), "..", "config")


def path(name):
    own = os.path.join(os.environ.get("LIFEOS_CONFIG") or REPO_CONFIG, name + ".json")
    return own if os.path.isfile(own) else os.path.join(REPO_CONFIG, name + ".example.json")


def load(name):
    with open(path(name), encoding="utf-8") as f:
        return json.load(f)
