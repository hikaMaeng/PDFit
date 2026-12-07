import csv
import os
import platform
import re
import subprocess


def resolve_gpu(selector, inventory, *, wsl):
    devices = [{"index": index.strip(), "uuid": uuid.strip(), "pci": pci.strip(), "name": name.strip()}
               for index, uuid, pci, name in csv.reader(inventory.splitlines(), skipinitialspace=True)]
    if re.fullmatch(r"0|[1-9][0-9]*", selector):
        matches = [device for device in devices if device["index"] == selector]
        # Linux's NVIDIA runtime may expose the sole Docker-reserved GPU as local index zero.
        # WSL can expose the entire host inventory even when a single GPU was requested.
        if not matches and not wsl and len(devices) == 1 and devices[0]["index"] == "0":
            matches = devices
    else:
        matches = [device for device in devices if device["uuid"].lower() == selector.lower()]
    if len(matches) != 1:
        raise RuntimeError(f"Requested GPU {selector!r} is not in the container's NVIDIA inventory")
    return matches[0]


def bind_model_gpu():
    selector = os.environ.get("PDFIT_COMIC_GPU", "0")
    listing = subprocess.check_output(
        ["nvidia-smi", "--query-gpu=index,uuid,pci.bus_id,name", "--format=csv,noheader,nounits"],
        text=True, timeout=15)
    device = resolve_gpu(selector, listing, wsl="microsoft" in platform.release().lower())
    os.environ["CUDA_DEVICE_ORDER"] = "PCI_BUS_ID"
    os.environ["CUDA_VISIBLE_DEVICES"] = device["uuid"]
    # The mask must precede CUDA initialization, including imports by Diffusers.
    import torch
    if torch.cuda.device_count() != 1:
        raise RuntimeError(f"CUDA did not isolate the requested GPU {device['uuid']}")
    actual = str(torch.cuda.get_device_properties(0).uuid).lower().removeprefix("gpu-")
    if actual != device["uuid"].lower().removeprefix("gpu-"):
        raise RuntimeError(f"CUDA selected {actual} instead of {device['uuid']}")
    return device
