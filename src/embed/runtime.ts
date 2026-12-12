// This entry runs only in the ESM embed, before any worker or font URLs resolve.
if (typeof document !== 'undefined') __webpack_base_uri__ = document.baseURI

// A failed native import can remain in the browser's module map. Count actual
// failures, not URL lookups: each export also resolves the same worker script.
const retries = new Map<string | number, number>()
const loadChunk = __webpack_chunk_load__
const scriptFilename = __webpack_get_script_filename__

__webpack_chunk_load__ = id => {
  const attempt = retries.get(id) ?? 0
  return loadChunk(id).catch(error => {
    // Concurrent callers of the same request advance by one attempt together.
    retries.set(id, attempt + 1)
    throw error
  })
}

__webpack_get_script_filename__ = id => {
  const file = scriptFilename(id)
  const retry = retries.get(id)
  return retry ? `${file}?retry=${retry}` : file
}

export {}
