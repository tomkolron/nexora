from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any


@dataclass
class CredentialField:
    key: str
    label: str
    secret: bool = False
    placeholder: str = ""
    required: bool = True


@dataclass
class PluginDevice:
    external_id: str
    name: str
    device_type: str  # switch | light | sensor | climate | cover | media_player
    model: str = ""


class IntegrationPlugin(ABC):
    id: str
    name: str
    description: str
    credentials_fields: list[CredentialField]

    @abstractmethod
    async def validate(self, config: dict[str, str]) -> None:
        """Raise ValueError with a user-friendly message if credentials are wrong."""

    @abstractmethod
    async def list_devices(self, config: dict[str, str]) -> list[PluginDevice]:
        """Return all devices accessible with these credentials."""

    @abstractmethod
    async def get_states(self, config: dict[str, str], device_ids: list[str]) -> dict[str, str]:
        """Return {external_id: state_string} for each requested device id."""

    @abstractmethod
    async def send_command(
        self, config: dict[str, str], device_id: str, command: str, params: dict[str, Any]
    ) -> None:
        """Send a command to a device. Raise ValueError on failure."""
