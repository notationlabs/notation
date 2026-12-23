#include <curl/curl.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

typedef struct {
    uint8_t *buf;
    size_t cap;
    size_t len;
    int truncated;
} WriteBuf;

static size_t write_cb(char *ptr, size_t size, size_t nmemb, void *userdata) {
    size_t total = size * nmemb;
    WriteBuf *wb = (WriteBuf *)userdata;
    if (wb->len + total > wb->cap) {
        size_t avail = wb->cap > wb->len ? wb->cap - wb->len : 0;
        if (avail > 0) {
            memcpy(wb->buf + wb->len, ptr, avail);
            wb->len += avail;
        }
        wb->truncated = 1;
        return total;
    }
    memcpy(wb->buf + wb->len, ptr, total);
    wb->len += total;
    return total;
}

/* Performs an audited TLS-verified HTTPS GET via system libcurl.
 * Returns HTTP status code (>= 100) on success, or negative CURLcode on error.
 */
int32_t notation_curl_get(
    const char *url,
    const char *auth_header,
    uint8_t *out_buf,
    size_t out_cap,
    uint64_t *out_len
) {
    if (!url || !out_buf || !out_len) return -1;
    *out_len = 0;

    CURL *curl = curl_easy_init();
    if (!curl) return -2;

    WriteBuf wb = { out_buf, out_cap, 0, 0 };
    struct curl_slist *headers = NULL;
    if (auth_header && auth_header[0] != '\0') {
        headers = curl_slist_append(headers, auth_header);
        curl_easy_setopt(curl, CURLOPT_HTTPHEADER, headers);
    }

    curl_easy_setopt(curl, CURLOPT_URL, url);
    curl_easy_setopt(curl, CURLOPT_SSL_VERIFYPEER, 1L);
    curl_easy_setopt(curl, CURLOPT_SSL_VERIFYHOST, 2L);
    curl_easy_setopt(curl, CURLOPT_FOLLOWLOCATION, 1L);
    curl_easy_setopt(curl, CURLOPT_TIMEOUT, 10L);
    curl_easy_setopt(curl, CURLOPT_USERAGENT, "notation-blood-spike/0.1");
    curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, write_cb);
    curl_easy_setopt(curl, CURLOPT_WRITEDATA, &wb);

    CURLcode res = curl_easy_perform(curl);
    long status = 0;
    if (res == CURLE_OK) {
        curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &status);
    }

    if (headers) curl_slist_free_all(headers);
    curl_easy_cleanup(curl);

    if (res != CURLE_OK) {
        return -(int32_t)res;
    }
    *out_len = (uint64_t)wb.len;
    return (int32_t)status;
}
