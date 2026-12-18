"""Stand-in for the stdlib ctypes module so the parakeet worker runs without libparakeet.so.

Shadowing works because this directory is placed on PYTHONPATH while the worker
itself lives under python/, which has no ctypes module of its own. Everything is
recorded to FAKE_PARAKEET_LOG as JSON lines for the test to assert on.
"""
import json
import os
import threading
import time

LOG = os.environ.get('FAKE_PARAKEET_LOG')
TEXTS = json.loads(os.environ.get('FAKE_PARAKEET_TEXTS', '[]')) if os.environ.get('FAKE_PARAKEET_TEXTS') else None


_lock = threading.Lock()


def _record(event):
    if LOG:
        with _lock:
            with open(LOG, 'a') as sink:
                sink.write(json.dumps(event) + '\n')
                sink.flush()


def _text(value):
    if isinstance(value, bytes):
        return value.decode('utf-8')
    return str(value)


class _Type:
    def __init__(self, name):
        self.name = name

    def __mul__(self, count):
        return _ArrayType(count)


class _ArrayType:
    def __init__(self, count):
        self.count = count

    def from_buffer(self, source):
        return _Buffer(source, self.count)


class _Buffer:
    def __init__(self, source, count):
        self.source = source
        self.count = count

    def __len__(self):
        return self.count


c_char_p = _Type('char_p')
c_void_p = _Type('void_p')
c_int = _Type('int')
c_float = _Type('float')


def POINTER(kind):
    return _Type('pointer:' + getattr(kind, 'name', str(kind)))


def string_at(ptr):
    if isinstance(ptr, _Ptr):
        return ptr.text.encode('utf-8')
    if isinstance(ptr, bytes):
        return ptr
    return str(ptr).encode('utf-8')


class _Ptr:
    """A non-null C pointer standing in for a malloc'd transcript."""
    def __init__(self, text):
        self.text = text

    def __bool__(self):
        return True


class _Fn:
    def __init__(self, name, impl):
        self.name = name
        self.impl = impl
        self.argtypes = None
        self.restype = None

    def __call__(self, *args):
        if self.argtypes is None:
            raise RuntimeError(f'argtypes missing for {self.name}')
        return self.impl(*args)


class _Lib:
    def __init__(self, path):
        self.path = path
        self.parakeet_capi_load = _Fn('load', self._load)
        self.parakeet_capi_load_error = _Fn('load_error', lambda: os.environ.get('FAKE_PARAKEET_LOAD_ERROR', 'boom').encode())
        self.parakeet_capi_last_error = _Fn('last_error', lambda ctx: os.environ.get('FAKE_PARAKEET_ERROR', 'boom').encode())
        self.parakeet_capi_free = _Fn('free', self._free)
        self.parakeet_capi_free_string = _Fn('free_string', lambda ptr: None)
        self.parakeet_capi_transcribe_pcm = _Fn('transcribe', self._transcribe)
        self.parakeet_capi_vad_pcm_json = _Fn('vad', self._vad)
        self._ZN2pk15set_num_threadsEi = _Fn('set_num_threads', self._threads)
        self._ZN2pk16shutdown_backendEv = _Fn('shutdown', self._shutdown)
        self._calls = 0

    def _load(self, path):
        _record({'event': 'load', 'path': _text(path)})
        if os.environ.get('FAKE_PARAKEET_LOAD_FAIL'):
            return None
        if 'silero' in _text(path):
            return 2
        return 1

    def _threads(self, count):
        _record({'event': 'threads', 'count': count})

    def _shutdown(self):
        _record({'event': 'shutdown'})

    def _free(self, ctx):
        _record({'event': 'free', 'ctx': ctx})

    def _transcribe(self, ctx, buf, count, rate, decoder):
        _record({'event': 'transcribe', 'ctx': ctx, 'n': count, 'rate': rate, 'decoder': decoder})
        delay = float(os.environ.get('FAKE_PARAKEET_DELAY', '0'))
        if delay:
            time.sleep(delay)
        if os.environ.get('FAKE_PARAKEET_TRANSCRIBE_FAIL'):
            return None
        self._calls += 1
        if TEXTS is not None and TEXTS:
            return _Ptr(TEXTS.pop(0))
        return _Ptr(os.environ.get('FAKE_PARAKEET_TEXT', 'hello'))

    def _vad(self, ctx, buf, count, rate, options):
        _record({
            'event': 'vad',
            'ctx': ctx,
            'n': count,
            'rate': rate,
            'options': json.loads(_text(options)) if options else None,
        })
        if os.environ.get('FAKE_PARAKEET_VAD_FAIL'):
            return None
        configured = os.environ.get('FAKE_PARAKEET_SEGMENTS')
        if configured:
            return json.dumps({'segments': json.loads(configured)})
        return json.dumps({'segments': [{'start': 0.0, 'end': round(count / 16000.0, 3)}]})


def CDLL(path):
    _record({'event': 'cdll', 'path': _text(path)})
    return _Lib(path)
