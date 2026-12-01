"use strict";
// In-place handlers for the original FastAPI document UI. No template/CSS fork.
function control(selector, type) {
    const item = document.querySelector(selector);
    if (!(item instanceof type))
        throw new Error('Missing document control: ' + selector);
    return item;
}
function record(value) {
    return value !== null && typeof value === 'object' ? value : {};
}
const form = control('#local-upload', HTMLFormElement);
const files = control('#doc-files', HTMLInputElement);
const zone = control('#drop-zone', HTMLElement);
const out = control('#upload-status', HTMLElement);
const button = control('#local-upload button', HTMLButtonElement);
const searchForm = control('#knowledge-search', HTMLFormElement);
const query = control('#query', HTMLInputElement);
const messages = new Map(Object.entries({
    unsupported_file: '不支援這個檔案類型或檔名。', empty_or_too_large: '檔案是空的或超過上限。',
    file_over_5mb: '單檔不能超過 5 MB。', duplicate_name: '此檔名已在清單，請先移除舊檔。',
    library_full: '已到文件或片段上限。', file_could_not_be_parsed: '讀取失敗，請檢查檔案完整性。',
    ocr_required: '有頁面沒有可靠文字層；本檔未加入查詢。請核對原頁，必要時做 OCR 再上傳。'
}));
async function send(items) {
    if (!items.length || button.disabled)
        return;
    button.disabled = true;
    let ok = 0;
    const fail = [];
    try {
        for (const file of items) {
            out.textContent = '處理中：' + file.name;
            try {
                const response = await fetch('/knowledge/files', {
                    method: 'POST', headers: { 'X-Demo-Local': '1', 'X-Demo-Filename': encodeURIComponent(file.name), 'Content-Type': 'application/octet-stream' }, body: file
                });
                const data = record(await response.json());
                if (response.ok) {
                    if (data.name !== file.name || data.status !== 'indexed' ||
                        typeof data.chunks !== 'number' || !Number.isSafeInteger(data.chunks) || data.chunks < 1) {
                        fail.push(file.name + '：無法確認索引結果。');
                    }
                    else
                        ok++;
                }
                else {
                    const code = typeof data.detail === 'string' ? data.detail : '';
                    const pages = Array.isArray(data.review_pages) ? data.review_pages.filter((n) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0) : [];
                    fail.push(file.name + '：' + (pages.length ? '第 ' + pages.join('、') + ' 頁需核對。' : '') +
                        (messages.get(code) || ([413, 503].includes(response.status) && code ? code : '未能讀取文件。')));
                }
            }
            catch {
                fail.push(file.name + '：目前連不到本機。');
            }
        }
        if (ok) {
            sessionStorage.setItem('doc-upload-message', '已索引 ' + ok + ' 份。' + fail.join('；'));
            const url = new URL(location.href);
            url.searchParams.set('source', 'local');
            url.searchParams.delete('q');
            location.assign(url);
        }
        else
            out.textContent = fail.join('；');
    }
    finally {
        button.disabled = false;
        files.value = '';
    }
}
form.addEventListener('submit', event => { event.preventDefault(); void send(Array.from(files.files ?? [])); });
zone.addEventListener('dragover', event => { event.preventDefault(); zone.classList.add('drop-active'); });
zone.addEventListener('dragleave', () => zone.classList.remove('drop-active'));
zone.addEventListener('drop', event => {
    event.preventDefault();
    zone.classList.remove('drop-active');
    void send(Array.from(event.dataTransfer?.files ?? []));
});
document.querySelectorAll('button[data-delete-doc]').forEach(item => item.addEventListener('click', async () => {
    const name = item.dataset.deleteDoc;
    if (!window.confirm(name ? '確定移除此暫存文件？原始檔不會被刪除。' : '確定清除全部暫存文件？原始檔不會被刪除。'))
        return;
    item.disabled = true;
    try {
        const response = await fetch('/knowledge/files' + (name ? '?name=' + encodeURIComponent(name) : ''), {
            method: 'DELETE', headers: { 'X-Demo-Local': '1' }
        });
        if (!response.ok)
            throw new Error('delete_failed');
        location.reload();
    }
    catch {
        out.textContent = '未能移除，請重新整理再試。';
        item.disabled = false;
    }
}));
const saved = sessionStorage.getItem('doc-upload-message');
if (saved) {
    out.textContent = saved;
    sessionStorage.removeItem('doc-upload-message');
}
let pendingSearch;
async function showResults(url) {
    pendingSearch?.abort();
    const active = new AbortController();
    pendingSearch = active;
    const root = control('#search-results', HTMLElement);
    root.setAttribute('aria-busy', 'true');
    try {
        const response = await fetch(url.pathname + url.search, { signal: active.signal, cache: 'no-store' });
        if (!response.ok)
            throw new Error('query_failed');
        const remote = new DOMParser().parseFromString(await response.text(), 'text/html');
        const replacement = remote.querySelector('#search-results');
        const nextSources = remote.querySelector('#document-sources');
        if (!replacement || !nextSources)
            throw new Error('missing_results');
        if (pendingSearch !== active)
            return;
        const before = window.scrollY;
        root.replaceWith(replacement);
        document.querySelector('#document-sources')?.replaceWith(nextSources);
        const nextTabs = remote.querySelector('.document-case-card');
        if (nextTabs)
            document.querySelector('.document-case-card')?.replaceWith(nextTabs);
        history.replaceState(null, '', url.pathname + url.search);
        if (window.scrollY !== before)
            window.scrollTo(0, before);
    }
    catch (error) {
        if (active !== pendingSearch || (error instanceof DOMException && error.name === 'AbortError'))
            return;
        root.querySelector('[data-search-error]')?.remove();
        const notice = document.createElement('p');
        notice.dataset.searchError = 'true';
        notice.setAttribute('role', 'status');
        notice.textContent = '查詢沒有成功，請再試一次。上方來源仍是上次成功結果。';
        root.prepend(notice);
    }
    finally {
        if (pendingSearch === active) {
            root.removeAttribute('aria-busy');
            pendingSearch = undefined;
        }
    }
}
searchForm.addEventListener('submit', event => {
    event.preventDefault();
    const url = new URL('/knowledge', location.origin);
    for (const [key, value] of new FormData(searchForm))
        if (typeof value === 'string')
            url.searchParams.append(key, value);
    void showResults(url);
});
document.querySelectorAll('a[data-knowledge-example]').forEach(link => link.addEventListener('click', event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        return;
    event.preventDefault();
    const url = new URL(link.href);
    const mode = new FormData(searchForm).get('mode');
    if (typeof mode === 'string')
        url.searchParams.set('mode', mode);
    query.value = url.searchParams.get('q') ?? '';
    void showResults(url);
}));
