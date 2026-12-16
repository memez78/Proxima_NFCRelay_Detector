/*
  Project Proxima - Reader firmware (ESP32 + PN532): forwards APDUs from the laptop to the card and times the exchange
  --------------------------------------------------------------
  The laptop sends ONE text line per request; this sketch forwards one APDU to the card,
  times only the card exchange (rtt_card_us), and answers with ONE text line.

  Requests (laptop -> ESP32):
    PING                     -> PONG,<library version>
    ACT                      -> ACT,1  (card found and activated)  or  ACT,0
    REACT                    -> REACT,1 / REACT,0  (restart the card: field off and on, then activate again)
    C,<id>,<want>,<hex>      -> exchange one APDU. <want>=1 asks for the response bytes.
  Answer to C:  R,<id>,<ok>,<rtt_card_us>,<respLen>,<SW hex>[,<response hex>]

  SAFETY (enforced here, not only in Python):
    - only SELECT (INS A4) and GPO (INS A8) commands are forwarded; everything else
      (for example VERIFY PIN, INS 20) is refused,
    - response bytes are returned ONLY for SELECT commands when asked; GPO responses
      (which can contain card data) are never sent back, only length and SW.

  Wiring (SPI): SCK=18, MISO=19, MOSI=23, SS=5.  Serial at 921600 baud.
  Needs the patched2 PN532_SPI library for sub-millisecond timing.
*/

#include <SPI.h>
#include <PN532_SPI.h>
#include <PN532.h>
#include <string.h>

PN532_SPI pn532spi(SPI, 5);
PN532 nfc(pn532spi);

const int RESP_MAX = 255;     // biggest response a uint8_t length can describe

uint8_t apdu[RESP_MAX];       // command bytes from the laptop
uint8_t resp[RESP_MAX];       // response bytes from the card
uint8_t respLen;

// Turn one hex character into 0..15 (or 255 if it is not a hex character).
uint8_t hexValue(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  return 255;
}

// Convert a hex string such as "00A404" to bytes. Returns the number of bytes, or -1 on error.
int hexToBytes(const String &hex, uint8_t *out, int maxLen) {
  if (hex.length() % 2 != 0) return -1;
  int count = hex.length() / 2;
  if (count > maxLen) return -1;
  for (int i = 0; i < count; i++) {
    uint8_t high = hexValue(hex[2 * i]);
    uint8_t low = hexValue(hex[2 * i + 1]);
    if (high == 255 || low == 255) return -1;
    out[i] = high * 16 + low;
  }
  return count;
}

// Print bytes as upper-case hex without spaces.
void printHexBytes(const uint8_t *data, int len) {
  for (int i = 0; i < len; i++) {
    if (data[i] < 0x10) Serial.print("0");
    Serial.print(data[i], HEX);
  }
}

void setup() {
  Serial.begin(921600);
  nfc.begin();
  uint32_t firmware = 0;
  for (int attempt = 1; attempt <= 5 && firmware == 0; attempt++) {   // the PN532 sometimes needs a moment to wake up
    firmware = nfc.getFirmwareVersion();
    if (firmware == 0) delay(500);
  }
  if (firmware == 0) {
    Serial.println("ERROR,PN532 not found (check wiring, SPI switches, replug USB)");
    while (1) delay(100);
  }
  nfc.setPassiveActivationRetries(0x30);   // give up after a while so the laptop can retry ACT
  nfc.SAMConfig();

  // Report which library is compiled in, so the data can never be mislabelled.
#if defined(PROXIMA_PATCH_LEVEL) && (PROXIMA_PATCH_LEVEL == 2)
  Serial.println("READY,patched2");
#elif defined(PROXIMA_POLL_US)
  Serial.println("READY,patched");
#else
  Serial.println("READY,original");
#endif
}

void loop() {
  if (!Serial.available()) return;
  String line = Serial.readStringUntil('\n');
  line.trim();

  if (line == "PING") {
    Serial.println("PONG");
    return;
  }

  if (line == "ACT") {
    Serial.println(nfc.inListPassiveTarget() ? "ACT,1" : "ACT,0");
    return;
  }

  if (line == "REACT") {
    // Restart the card after a failed command: radio field off and on, then look for the card again.
    // (Calling inListPassiveTarget() alone does not work while the card is still in its protocol session.)
    nfc.setRFField(0x00, 0x00);                    // field off
    delay(100);                                    // long enough for the card to lose power
    nfc.setRFField(0x00, 0x01);                    // field on
    delay(50);
    bool found = false;
    for (int attempt = 1; attempt <= 5 && !found; attempt++) {
      found = nfc.inListPassiveTarget();
      if (!found) delay(100);
    }
    Serial.println(found ? "REACT,1" : "REACT,0");
    return;
  }

  if (line.startsWith("C,")) {
    // Split "C,<id>,<want>,<hex>" into its parts.
    int comma1 = line.indexOf(',', 2);
    int comma2 = line.indexOf(',', comma1 + 1);
    if (comma1 < 0 || comma2 < 0) { Serial.println("ERROR,bad request"); return; }
    String id = line.substring(2, comma1);
    int want = line.substring(comma1 + 1, comma2).toInt();     // 1 = send the response bytes back
    String hex = line.substring(comma2 + 1);

    int apduLen = hexToBytes(hex, apdu, RESP_MAX);
    if (apduLen < 4) { Serial.println("ERROR,bad hex"); return; }

    // Safety allow-list: only SELECT (A4) and GPO (A8). Anything else, such as VERIFY PIN, is refused.
    uint8_t ins = apdu[1];
    if (ins != 0xA4 && ins != 0xA8) {
      Serial.print("R,"); Serial.print(id); Serial.println(",0,0,0,REFUSED");
      return;
    }

    memset(resp, 0, RESP_MAX);
    respLen = RESP_MAX;
    unsigned long start_us = micros();                         // start of the card exchange
    bool ok = nfc.inDataExchange(apdu, apduLen, resp, &respLen);
    unsigned long rtt_card_us = micros() - start_us;           // end of the card exchange

    Serial.print("R,");
    Serial.print(id);
    Serial.print(",");
    Serial.print(ok);
    Serial.print(",");
    Serial.print(rtt_card_us);
    Serial.print(",");
    Serial.print(respLen);
    Serial.print(",");
    if (ok && respLen >= 2) {
      printHexBytes(&resp[respLen - 2], 2);                    // SW1 SW2
    } else {
      Serial.print("0000");
    }
    if (want == 1 && ok && ins == 0xA4) {                      // bytes only for SELECT, never for GPO
      Serial.print(",");
      printHexBytes(resp, respLen);
    }
    Serial.println();
    return;
  }

  Serial.println("ERROR,unknown request");
}
