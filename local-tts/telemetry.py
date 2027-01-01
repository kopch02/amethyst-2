"""Windows GPU counters for one process. Call read() about every 175 ms."""
import ctypes as ct
from math import isfinite
import os


_DWORD = ct.c_uint32
_HANDLE = ct.c_void_p
_MORE_DATA = 0x800007D2
_FORMAT = 0x0200 | 0x8000  # PDH_FMT_DOUBLE | PDH_FMT_NOCAP100 (memory is in bytes)


class _Value(ct.Structure):
    _fields_ = [('status', _DWORD), ('number', ct.c_double)]


class _Item(ct.Structure):
    _fields_ = [('name', ct.c_wchar_p), ('value', _Value)]


def _load_pdh():
    pdh = ct.WinDLL('pdh.dll', winmode=0x800)  # LOAD_LIBRARY_SEARCH_SYSTEM32
    pointer = ct.POINTER
    for name, args in (
        ('PdhOpenQueryW', [ct.c_wchar_p, ct.c_size_t, pointer(_HANDLE)]),
        ('PdhAddEnglishCounterW', [_HANDLE, ct.c_wchar_p, ct.c_size_t, pointer(_HANDLE)]),
        ('PdhCollectQueryData', [_HANDLE]),
        ('PdhGetFormattedCounterArrayW', [_HANDLE, _DWORD, pointer(_DWORD), pointer(_DWORD), ct.c_void_p]),
        ('PdhCloseQuery', [_HANDLE]),
    ):
        function = getattr(pdh, name)
        function.argtypes = args
        function.restype = _DWORD
    return pdh


class GpuMeter:
    """Peak busy engine (%) and dedicated MiB for a PID, across its GPU contexts.

    The first utilization reading needs two samples. Missing counters or a process
    without a GPU context yield (None, None). No polling thread or sleep is used.
    """

    def __init__(self, pid):
        self._query = _HANDLE()
        if os.name != 'nt' or not isinstance(pid, int) or pid <= 0:
            return
        self._prefix = f'pid_{pid}_'
        try:
            self._pdh = _load_pdh()
            if self._pdh.PdhOpenQueryW(None, 0, ct.byref(self._query)):
                return
            self._engine = self._add(fr'\GPU Engine({self._prefix}*)\Utilization Percentage')
            self._memory = self._add(fr'\GPU Process Memory({self._prefix}*)\Dedicated Usage')
            # The worker may create its first CUDA context after the query opens.
            self._pdh.PdhCollectQueryData(self._query)
        except (AttributeError, OSError):
            self.close()

    def _add(self, path):
        counter = _HANDLE()
        if self._pdh.PdhAddEnglishCounterW(self._query, path, 0, ct.byref(counter)):
            raise OSError('GPU performance counter unavailable')
        return counter

    def _values(self, counter):
        fetch = self._pdh.PdhGetFormattedCounterArrayW
        size = _DWORD()
        count = _DWORD()
        args = (counter, _FORMAT, ct.byref(size), ct.byref(count))
        if fetch(*args, None) != _MORE_DATA or not size.value:
            return []
        buf = ct.create_string_buffer(size.value)
        if fetch(*args, buf):
            return []
        items = (_Item * count.value).from_buffer(buf)
        return [item.value.number for item in items
                if item.name and item.name.startswith(self._prefix) and item.value.status in (0, 1)
                and isfinite(item.value.number) and item.value.number >= 0]

    def read(self):
        if not self._query or self._pdh.PdhCollectQueryData(self._query):
            return None, None
        engines = self._values(self._engine)
        memory = self._values(self._memory)
        if not engines or not memory:
            return None, None
        return min(100.0, max(engines)), sum(memory) / (1024 * 1024)

    def close(self):
        if self._query:
            self._pdh.PdhCloseQuery(self._query)
            self._query = _HANDLE()
