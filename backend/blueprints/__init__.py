"""Flask Blueprints package for Sangita backend."""

from blueprints.admin import admin_bp
from blueprints.auth import auth_bp
from blueprints.library import library_bp
from blueprints.lyrics import lyrics_bp
from blueprints.playlists import playlists_bp
from blueprints.search import search_bp
from blueprints.stream import stream_bp

ALL_BLUEPRINTS = (
    auth_bp,
    library_bp,
    playlists_bp,
    stream_bp,
    search_bp,
    admin_bp,
    lyrics_bp,
)
