#pragma once
// Copy to ReaderConfig.h locally; that file is excluded from Git.
// SPI wiring as identified in Sven’s photos (2026-12-27).
// Confirm pin labels before upload; select exactly one transport.
// #define FAMILY_PN532_I2C
#define FAMILY_PN532_SPI
// #define FAMILY_PN532_UART

// I2C: GPIO numbers (not pin positions).
// #define FAMILY_SDA 21
// #define FAMILY_SCL 22
// SPI:
#define FAMILY_SCK 18
#define FAMILY_MISO 19
#define FAMILY_MOSI 23
#define FAMILY_CS 5
// UART: RX/TX from ESP32 perspective.
// #define FAMILY_RX 16
// #define FAMILY_TX 17
// Optional: only if a real active-low PN532 RSTPD_N input is connected.
// Do NOT use RSTO (output). -1 means no hardware reset.
#define FAMILY_PN532_RESET -1

inline constexpr char WIFI_SSID[] = "YOUR_WIFI_SSID";
inline constexpr char WIFI_PASSWORD[] = "YOUR_WIFI_PASSWORD";
inline constexpr char DEVICE_KEY[] = "YOUR_EXISTING_ESP32_DEVICE_KEY";
// Trusted root CA PEM for family.skords.de's certificate chain.
// Do not use the leaf certificate or disable certificate verification.
inline constexpr char TLS_ROOT_CA[] = "REPLACE_WITH_VERIFIED_ROOT_CA_PEM";
