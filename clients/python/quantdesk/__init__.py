"""Python client for QuantDesk trading signals."""
from .client import Client, QuantDeskError, Signal

__all__ = ["Client", "Signal", "QuantDeskError"]
__version__ = "0.1.0"
