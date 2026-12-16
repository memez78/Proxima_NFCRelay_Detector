/*
  Project Proxima - chip check: which chip family is each card?
  --------------------------------------------------------------
  Prints only the card's ACTIVATION data (no payment data, no card number):
    ATQA  = answer to request (2 bytes)
    SAK   = select acknowledge (1 byte; bit 0x20 set = card speaks ISO 14443-4)
    ATS   = answer to select (the card's protocol parameters, including its Frame Waiting Integer)
  The card's UID is NOT printed.
  Cards with the same chip and the same operating-system build often give the same ATQA, SAK and ATS,
  but identical bytes do NOT prove identical silicon; different bytes DO show different configurations.

  Tap one card at a time. Serial Monitor at 115200 baud. Wiring (SPI): SCK=18, MISO=19, MOSI=23, SS=5.
*/

#include <SPI.h>
#include <PN532_SPI.h>
#include <PN532.h>

PN532_SPI pn532spi(SPI, 5);
PN532 nfc(pn532spi);

// Print bytes as upper-case hex with spaces.
void printHex(const uint8_t *data, int len) {
  for (int i = 0; i < len; i++) {
    if (data[i] < 0x10) Serial.print("0");
    Serial.print(data[i], HEX);
    Serial.print(" ");
  }
}

unsigned long lastHeartbeat_ms = 0;               // when we last said "still waiting"

void setup() {
  Serial.begin(115200);
  delay(1500);                                    // give the Serial Monitor time to connect before we print
  Serial.println();
  Serial.println("=== chip_check is running (Serial Monitor must be at 115200 baud) ===");

  nfc.begin();
  uint32_t firmware = 0;
  for (int attempt = 1; attempt <= 5 && firmware == 0; attempt++) {   // the PN532 sometimes needs a moment to wake up
    firmware = nfc.getFirmwareVersion();
    Serial.print("PN532 check, attempt "); Serial.print(attempt);
    Serial.println(firmware ? ": found" : ": no answer");
    if (firmware == 0) delay(500);
  }
  if (firmware == 0) {
    Serial.println("ERROR: PN532 not found (check wiring, SPI switches, replug USB)");
    while (1) delay(100);
  }
  nfc.SAMConfig();
  Serial.println("READY: tap ONE card on the antenna. It prints once, then asks you to remove it.");
}

void loop() {
  uint8_t uid[10];
  uint8_t uidLength = 0;

  // Activate the card; the PN532 leaves its full answer in an internal buffer that we can read.
  if (!nfc.readPassiveTargetID(PN532_MIFARE_ISO14443A, uid, &uidLength, 500)) {
    if (millis() - lastHeartbeat_ms > 3000) {     // heartbeat so silence never looks like a crash
      Serial.println("... waiting for a card");
      lastHeartbeat_ms = millis();
    }
    delay(100);
    return;
  }

  uint8_t bufferLength = 0;
  uint8_t *buf = nfc.getBuffer(&bufferLength);
  // Layout: [0] cards found, [1] card number, [2..3] ATQA, [4] SAK, [5] UID length, [6..] UID, then ATS length + ATS.
  uint8_t atqa_high = buf[2];
  uint8_t atqa_low = buf[3];
  uint8_t sak = buf[4];
  uint8_t uidLen = buf[5];
  int atsStart = 6 + uidLen;                       // we skip over the UID bytes without printing them

  Serial.println("---- card detected ----");
  Serial.print("ATQA: "); printHex(&atqa_high, 1); printHex(&atqa_low, 1); Serial.println();
  Serial.print("SAK:  "); printHex(&sak, 1);
  Serial.println((sak & 0x20) ? "(ISO 14443-4 capable)" : "(not ISO 14443-4)");
  Serial.print("UID length: "); Serial.println(uidLen);   // length only, not the value

  // ATS: first byte TL = its own length (including TL). Then T0, then optional TA(1), TB(1), TC(1), then historical bytes.
  uint8_t atsLength = buf[atsStart];
  if (atsLength >= 2 && atsLength <= 40 && atsStart + atsLength < bufferLength) {
    uint8_t *ats = &buf[atsStart];
    Serial.print("ATS ("); Serial.print(atsLength); Serial.print(" bytes): "); printHex(ats, atsLength); Serial.println();

    uint8_t t0 = ats[1];
    int pos = 2;
    Serial.print("  FSCI (max frame size code): "); Serial.println(t0 & 0x0F);
    if (t0 & 0x10) { Serial.print("  TA(1): "); printHex(&ats[pos], 1); Serial.println(); pos++; }
    if (t0 & 0x20) {
      uint8_t tb = ats[pos];
      uint8_t fwi = tb >> 4;                       // Frame Waiting Integer: the card's maximum answer delay
      Serial.print("  TB(1): "); printHex(&tb, 1);
      Serial.print(" -> FWI "); Serial.print(fwi);
      Serial.print(", SFGI "); Serial.print(tb & 0x0F);
      Serial.print(", frame waiting time about "); Serial.print(302UL << fwi); Serial.println(" us");
      pos++;
    }
    if (t0 & 0x40) { Serial.print("  TC(1): "); printHex(&ats[pos], 1); Serial.println(); pos++; }
    if (pos < atsLength) {
      Serial.print("  historical bytes: "); printHex(&ats[pos], atsLength - pos); Serial.println();
    }
  } else {
    Serial.println("ATS: not found in the answer (raw bytes after the UID follow)");
    printHex(&buf[atsStart], 12); Serial.println();
  }

  Serial.println("Remove the card, then tap the next one.\n");
  // Wait until the card is gone so one tap prints only once.
  while (nfc.readPassiveTargetID(PN532_MIFARE_ISO14443A, uid, &uidLength, 300)) {
    delay(200);
  }
}
