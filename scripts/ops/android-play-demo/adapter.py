"""ELM327-like BLE peripheral. This process runs on the CI host, outside Xpeed."""
import asyncio
import json
import sys
import time
from pathlib import Path

DEVICE_NAME = "Simulated ELM327"
DEVICE_ADDRESS = "F2:01:02:03:04:05"


class Elm327:
    def __init__(self):
        self.header = "7DF"
        self.ignition = False
        self.rpm_reads = 0
        self.speed_reads = 0

    def reply(self, command):
        command = "".join(command.upper().split())
        if command.startswith("ATSH"):
            self.header = command[4:]
        if command in {"ATZ", "ATI"}:
            return "ELM327 v1.5"
        if command == "ATDPN":
            return "A6"
        if command == "ATRV":
            return "14.1V" if self.ignition else "12.4V"
        if command.startswith("AT"):
            return "OK"
        if self.header not in {"7DF", "7E0"}:
            return "NO DATA"
        if not self.ignition:
            return "SEARCHING...\rUNABLE TO CONNECT" if command == "0100" else "NO DATA"
        if command == "0100":
            return "410008180000"
        if command == "0120":
            return "412000000000"
        if command.startswith("01"):
            pairs = []
            for index in range(2, len(command), 2):
                pid = command[index : index + 2]
                if pid == "05":
                    pairs.append("055A")
                elif pid == "0C":
                    self.rpm_reads += 1
                    pairs.append(f"0C{(760 + 13 * (self.rpm_reads % 20)) * 4:04X}")
                elif pid == "0D":
                    # Stationary by design. Exercise live polling without generating a fake drive.
                    self.speed_reads += 1
                    pairs.append("0D00")
            if pairs:
                return "41" + "".join(pairs)
        return {"03": "4300", "07": "4700", "0A": "4A00"}.get(command, "NO DATA")


def chunks(reply):
    data = (reply + "\r\r>").encode("ascii")
    return [data[index : index + 20] for index in range(0, len(data), 20)]


async def serve(state_dir):
    from bumble.core import AdvertisingData, UUID
    from bumble.device import Device
    from bumble.gatt import Characteristic, CharacteristicValue, Service
    from bumble.hci import Address
    from bumble.host import Host
    from bumble.transport import open_transport

    transport_name = "android-netsim:name=xpeed_simulated_elm327"
    elm = Elm327()
    pending = bytearray()
    requests = asyncio.Queue()
    status = state_dir / "adapter.json"

    def write(connection, data):
        del connection
        pending.extend(data)
        while (end := pending.find(b"\r")) != -1:
            sentence = bytes(pending[:end]).decode("ascii", "ignore")
            del pending[:end + 1]
            requests.put_nowait(sentence)
        if len(pending) > 512:
            pending.clear()

    link_open = False

    def snapshot():
        state = {
            "ignition": elm.ignition,
            "gatt_link_open": link_open,
            "stationary_rpm_reads": elm.rpm_reads,
            "stationary_speed_reads": elm.speed_reads,
        }
        tmp = status.with_suffix(".tmp")
        tmp.write_text(json.dumps(state), encoding="utf8")
        for attempt in range(5):
            try:
                tmp.replace(status)
                return
            except PermissionError:
                if sys.platform != "win32" or attempt == 4:
                    raise
                # Windows can reject replacement while the reader holds the
                # preceding snapshot open. Keep readers atomic and retry.
                time.sleep(0.015)

    def on_disconnect(*_):
        nonlocal link_open
        link_open = False
        snapshot()

    def on_connection(connection):
        nonlocal link_open
        pending.clear()
        link_open = True
        connection.on("disconnection", on_disconnect)
        snapshot()

    async with await open_transport(transport_name) as transport:
        device = Device(DEVICE_NAME, address=Address(DEVICE_ADDRESS), host=Host(transport.source, transport.sink))
        device.on("connection", on_connection)
        # Xpeed accepts the normal ELM-style 16-bit service and uses this one
        # characteristic for writes and notifications on the connected peer.
        serial = Characteristic(
            UUID.from_16_bits(0xFFE1),
            Characteristic.Properties.NOTIFY | Characteristic.Properties.WRITE | Characteristic.Properties.WRITE_WITHOUT_RESPONSE,
            Characteristic.WRITEABLE,
            CharacteristicValue(write=write),
        )
        device.add_service(Service(UUID.from_16_bits(0xFFE0), [serial]))
        await device.power_on()
        advert = AdvertisingData([
            (AdvertisingData.FLAGS, b"\x06"),
            (AdvertisingData.COMPLETE_LOCAL_NAME, DEVICE_NAME.encode("ascii")),
            (AdvertisingData.COMPLETE_LIST_OF_16_BIT_SERVICE_CLASS_UUIDS, bytes.fromhex("e0ff")),
        ])
        await device.start_advertising(advertising_data=bytes(advert), auto_restart=True)
        (state_dir / "adapter.ready").touch()
        while True:
            command = await requests.get()
            elm.ignition = (state_dir / "ignition-on").is_file()
            for frame in chunks(elm.reply(command)):
                await device.notify_subscribers(serial, frame)
            snapshot()


if __name__ == "__main__":
    asyncio.run(serve(Path(sys.argv[1])))
