#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <esp_task_wdt.h>
#include <esp_system.h>
#include <time.h>
#include <stdlib.h>
#include "ReaderConfig.h"
#include "ScanPolicy.h"

#if (defined(FAMILY_PN532_I2C) + defined(FAMILY_PN532_SPI) + defined(FAMILY_PN532_UART)) != 1
#error "Select the connected PN532 interface in ReaderConfig.h."
#endif
#include <PN532.h>
#if defined(FAMILY_PN532_I2C)
#include <Wire.h>
#include <PN532_I2C.h>
PN532_I2C transport(Wire);
#elif defined(FAMILY_PN532_SPI)
#include <SPI.h>
#include <PN532_SPI.h>
PN532_SPI transport(SPI, FAMILY_CS);
#else
#include <PN532_HSU.h>
PN532_HSU transport(Serial1, FAMILY_RX, FAMILY_TX);
#endif

PN532 reader(transport);
ScanPolicy scans;
RequestBudget budget;
constexpr char endpoint[] = "https://family.skords.de/api/auth/nfc-login";
constexpr uint32_t readerRetryMs = 3000, wifiRetryMs = 10000;
uint32_t lastReaderAttempt = 0, lastWifiAttempt = 0, lastStatus = 0;
uint32_t scansSeen = 0, attempts = 0, successes = 0, readerFaults = 0;
bool readerReady = false, firstReaderAttempt = true, watchdog = false;
bool ntpStarted = false, wifiWasConnected = false;

void feedWatchdog() {
  if (watchdog) esp_task_wdt_reset();
}

void initWatchdog() {
  // Arduino-ESP32 3.x / ESP-IDF 5.x. Panic triggers a reset instead of
  // requiring someone to unplug the reader if a library call truly hangs.
  esp_task_wdt_config_t cfg{};
  cfg.timeout_ms = 20000;
  cfg.idle_core_mask = (1U << portNUM_PROCESSORS) - 1U;
  cfg.trigger_panic = true;
  esp_err_t err = esp_task_wdt_init(&cfg);
  if (err == ESP_ERR_INVALID_STATE) err = esp_task_wdt_reconfigure(&cfg);
  if (err == ESP_OK) {
    if (esp_task_wdt_status(nullptr) != ESP_OK) err = esp_task_wdt_add(nullptr);
    watchdog = (err == ESP_OK);
  }
  Serial.printf("[wdt] %s\n", watchdog ? "active (20s)" : "NOT active");
}

bool validConfig() {
  return WIFI_SSID[0] && strcmp(WIFI_SSID, "YOUR_WIFI_SSID") != 0 &&
    DEVICE_KEY[0] && strcmp(DEVICE_KEY, "YOUR_EXISTING_ESP32_DEVICE_KEY") != 0 &&
    strstr(TLS_ROOT_CA, "-----BEGIN CERTIFICATE-----") != nullptr;
}

void serviceWifi(uint32_t now) {
  const bool connected = WiFi.status() == WL_CONNECTED;
  if (connected != wifiWasConnected) {
    Serial.println(connected ? "[wifi] connected" : "[wifi] disconnected");
    wifiWasConnected = connected;
  }
  if (connected) {
    if (!ntpStarted) {
      configTime(0, 0, "pool.ntp.org", "time.cloudflare.com");
      ntpStarted = true;
    }
  } else if (uint32_t(now - lastWifiAttempt) >= wifiRetryMs) {
    lastWifiAttempt = now;
    WiFi.reconnect(); // no blocking wait, keep sensing even while offline
  }
}

bool initializeReader() {
  if (FAMILY_PN532_RESET >= 0) {
    pinMode(FAMILY_PN532_RESET, OUTPUT);
    digitalWrite(FAMILY_PN532_RESET, LOW);
    delay(50);
    digitalWrite(FAMILY_PN532_RESET, HIGH);
    delay(100);
  }
#if defined(FAMILY_PN532_I2C)
  Wire.end();
  if (!Wire.begin(FAMILY_SDA, FAMILY_SCL, 100000)) return false;
  Wire.setTimeOut(50);
#elif defined(FAMILY_PN532_SPI)
  SPI.end();
  SPI.begin(FAMILY_SCK, FAMILY_MISO, FAMILY_MOSI, FAMILY_CS);
#endif
  reader.begin();
  const uint32_t version = reader.getFirmwareVersion();
  Serial.printf("[diag] Firmware version: 0x%08lX\n", (unsigned long)version);
  if (!version) {
    Serial.println("[diag] Firmware detection FAILED");
    return false;
  }

  // SAMConfiguration and RFConfiguration return no payload on success.
  // Seeed's boolean wrappers may mistake a valid zero-length response
  // for failure. Check the acknowledged command and response directly.
  PN532Interface &link = transport;
  uint8_t response[32];

  const uint8_t sam[] = {0x14, 0x01, 0x14, 0x01};
  if (link.writeCommand(sam, sizeof(sam)) != 0) {
    Serial.println("[diag] SAM command FAILED");
    return false;
  }
  int result = link.readResponse(response, sizeof(response), 1000);
  Serial.printf("[diag] SAM response: %d\n", result);
  if (result != 0) return false;

  // Finite RF activation retries as well as a finite host read timeout.
  const uint8_t retries[] = {0x32, 0x05, 0xFF, 0x01, 0x01};
  if (link.writeCommand(retries, sizeof(retries)) != 0) {
    Serial.println("[diag] Retry command FAILED");
    return false;
  }
  result = link.readResponse(response, sizeof(response), 1000);
  Serial.printf("[diag] Retry response: %d\n", result);
  if (result != 0) return false;
  Serial.printf("[pn532] ready, firmware %02lX.%02lX\n",
    (unsigned long)((version >> 16) & 255), (unsigned long)((version >> 8) & 255));
  return true;
}

void transmit(const TagUid& uid) {
  ++scansSeen;
  // Never queue a grant for later. If delivery fails, remove and reapply.
  if (WiFi.status() != WL_CONNECTED || time(nullptr) < 1735689600) {
    Serial.println("[scan] WiFi or clock not ready; remove and reapply");
    return;
  }
  if (!budget.admit(millis())) {
    Serial.println("[scan] request budget exhausted; wait and reapply");
    return;
  }
  ++attempts;
  char hex[21], body[48];
  uid.hex(hex);
  snprintf(body, sizeof(body), "{\"nfc_uid\":\"%s\"}", hex);
  WiFiClientSecure tls;
  tls.setCACert(TLS_ROOT_CA);
  tls.setHandshakeTimeout(5);
  HTTPClient http;
  http.setConnectTimeout(4000);
  http.setTimeout(4000);
  http.setReuse(false);
  http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
  if (!http.begin(tls, endpoint)) {
    Serial.println("[http] begin failed; remove and reapply");
    return;
  }
  const char* headers[] = {"Retry-After"};
  http.collectHeaders(headers, 1);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Key", DEVICE_KEY);
  feedWatchdog();
  const int code = http.POST(reinterpret_cast<uint8_t*>(body), strlen(body));
  if (code == 200) ++successes;
  if (code == 429) {
    const String retry = http.header("Retry-After");
    // A seconds header is expected; malformed/date values fall back to 60s.
    char* end = nullptr;
    unsigned long secs = strtoul(retry.c_str(), &end, 10);
    if (!retry.length() || !end || *end != '\0') secs = 60;
    budget.rateLimited(millis(), secs > 3600 ? 3600 : uint32_t(secs));
  }
  http.end();
  tls.stop();
  Serial.printf("[http] result=%d, heap=%u, minheap=%u\n",
    code, ESP.getFreeHeap(), ESP.getMinFreeHeap());
  // No UID, response body, WiFi password or device key in logs.
}

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.printf("[boot] Family NFC reader, reset reason=%d\n", (int)esp_reset_reason());
  if (!validConfig()) {
    Serial.println("[config] fill ReaderConfig.h including trusted CA; no requests sent");
    return;
  }
  initWatchdog();
  WiFi.persistent(false);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  lastWifiAttempt = millis();
}

void loop() {
  if (!validConfig()) { delay(1000); return; }
  feedWatchdog();
  uint32_t now = millis();
  serviceWifi(now);
  if (!readerReady) {
    if (firstReaderAttempt || uint32_t(now - lastReaderAttempt) >= readerRetryMs) {
      firstReaderAttempt = false;
      readerReady = initializeReader();
      lastReaderAttempt = millis();
      if (!readerReady) {
        ++readerFaults;
        scans.readerFault();
        Serial.println("[pn532] init failed; retrying");
      }
    }
  } else {
    // The library returns false for both no-card and transport failure.
    // Probe the module before treating false as proof of absence.
    uint8_t uidBuffer[32]{}, length = 0;
    const bool present = reader.readPassiveTargetID(PN532_MIFARE_ISO14443A, uidBuffer, &length, 500);
    if (present && (length == 4 || length == 7 || length == 10)) {
      TagUid uid{};
      uid.length = length;
      memcpy(uid.bytes, uidBuffer, length);
      if (scans.observed(uid)) transmit(uid);
    } else if (!present && reader.getFirmwareVersion()) {
      scans.absent(millis());
    } else {
      ++readerFaults;
      scans.readerFault();
      readerReady = false;
      lastReaderAttempt = millis();
      Serial.println("[pn532] communication failed; recovering");
    }
  }
  now = millis();
  if (uint32_t(now - lastStatus) >= 30000) {
    lastStatus = now;
    Serial.printf("[status] uptime=%lus reader=%d wifi=%d scans=%lu attempts=%lu ok=%lu faults=%lu heap=%u minheap=%u\n",
      (unsigned long)(now/1000), readerReady, WiFi.status()==WL_CONNECTED,
      (unsigned long)scansSeen, (unsigned long)attempts, (unsigned long)successes,
      (unsigned long)readerFaults, ESP.getFreeHeap(), ESP.getMinFreeHeap());
  }
  feedWatchdog();
  delay(100);
}
