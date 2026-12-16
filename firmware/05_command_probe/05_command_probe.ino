/*
  Project Proxima - Step 5: command probe (does a card answer the commands after SELECT AID?)
  --------------------------------------------------------------
  This sketch is only a test: it does NOT record data and does NOT connect to anything.
  It tells you, for the card on the antenna, which commands the card answers and how long they take.

  What it does (one card at a time, offline, the card only talks to this ESP32):
    1) SELECT PPSE and SELECT AID (what the project uses), timed.
    2) It reads the scheme from the AID: Visa, Mastercard or other.
    3) READ RECORD, blind, record 1 of SFI 1 to 4. This only reads. It shows which records the card
       answers before GPO. Many cards answer 6985 or 6A83 here, that is normal.
    4) GPO, ONLY on a Mastercard, ONLY once per run, ONLY if you type y.
       On a Visa card GPO also makes the cryptogram (Radu et al. 2022, Fig. 2), so it is BLOCKED here.
       After GPO the sketch reads the records listed in the card's answer (at most 6).

  SAFETY (enforced in this sketch):
    - only INS A4 (SELECT), A8 (GPO) and B2 (READ RECORD) can be sent; GENERATE AC (AE) and VERIFY PIN (20)
      are refused,
    - response bytes are NEVER printed; only the length, the status word (SW) and the time,
      because READ RECORD and GPO answers can contain the card number,
    - GPO only once per card placement, and only after you type y,
    - nothing is stored and nothing leaves this laptop.
  Use only expired cards, and card_1 for GPO (as decided earlier).

  Wiring (SPI): SCK=18, MISO=19, MOSI=23, SS=5. Serial Monitor at 115200 baud, line ending: No line ending.
  Needs the same PN532 library as 04_reader_firmware.
*/

#include <SPI.h>
#include <PN532_SPI.h>
#include <PN532.h>
#include <string.h>

PN532_SPI pn532spi(SPI, 5);
PN532 nfc(pn532spi);

const int RESP_MAX = 255;   // biggest response buffer a uint8_t length can describe

uint8_t resp[RESP_MAX];
uint8_t respLen;


// Send one APDU, time it, print length, SW and time (never the response bytes). Returns false if the card did not answer.
bool timeApdu(const char *name, uint8_t *apdu, uint8_t apduLen) {
  uint8_t ins = apdu[1];
  if (ins != 0xA4 && ins != 0xA8 && ins != 0xB2) {   // the allow-list: SELECT, GPO, READ RECORD
    Serial.print(name);
    Serial.println(" | REFUSED by the allow-list");
    return false;
  }

  memset(resp, 0, RESP_MAX);
  respLen = RESP_MAX;
  unsigned long start = micros();
  bool ok = nfc.inDataExchange(apdu, apduLen, resp, &respLen);
  unsigned long durationUs = micros() - start;

  Serial.print(name);
  Serial.print(" | ");
  Serial.print(durationUs / 1000.0, 2);
  Serial.print(" ms | ok=");
  Serial.print(ok);
  Serial.print(" respLen=");
  Serial.print(respLen);
  Serial.print(" SW=");
  if (ok && respLen >= 2) {
    if (resp[respLen - 2] < 0x10) Serial.print("0");
    Serial.print(resp[respLen - 2], HEX);
    if (resp[respLen - 1] < 0x10) Serial.print("0");
    Serial.print(resp[respLen - 1], HEX);
  } else {
    Serial.print("----");
  }
  Serial.println();
  return ok;
}


// Radio field off and on, so the PN532 forgets the card it was talking to (the same idea as REACT in 04_reader_firmware).
void resetField() {
  nfc.setRFField(0x00, 0x00);
  delay(100);
  nfc.setRFField(0x00, 0x01);
  delay(50);
}


// Wait until the user types a character; true if it was y.
bool askYes(const char *question) {
  Serial.println(question);
  while (Serial.available()) Serial.read();
  while (!Serial.available()) delay(20);
  char answer = Serial.read();
  while (Serial.available()) Serial.read();
  return answer == 'y' || answer == 'Y';
}


// Send the same read-only command many times and print the median time and the noise (MAD x 1.4826, like the notebook).
// Only used for SELECT and READ RECORD, never for GPO (GPO moves the card's counter).
void noiseTest(const char *name, uint8_t *apdu, uint8_t apduLen) {
  const int REPEATS = 30;
  float times_ms[REPEATS];
  int good = 0;
  for (int i = 0; i < REPEATS; i++) {
    memset(resp, 0, RESP_MAX);
    respLen = RESP_MAX;
    unsigned long start = micros();
    bool ok = nfc.inDataExchange(apdu, apduLen, resp, &respLen);
    unsigned long durationUs = micros() - start;
    if (ok && respLen >= 2 && resp[respLen - 2] == 0x90 && resp[respLen - 1] == 0x00) {
      times_ms[good] = durationUs / 1000.0;
      good++;
    }
  }
  if (good < 10) {
    Serial.print("   noise test "); Serial.print(name); Serial.print(": only "); Serial.print(good); Serial.println(" good answers, skipped");
    return;
  }

  // median, then the median of the distances from it (simple sort, 30 values)
  float sorted[REPEATS];
  for (int i = 0; i < good; i++) sorted[i] = times_ms[i];
  for (int i = 1; i < good; i++) { float v = sorted[i]; int j = i - 1; while (j >= 0 && sorted[j] > v) { sorted[j + 1] = sorted[j]; j--; } sorted[j + 1] = v; }
  float median = sorted[good / 2];
  float distances[REPEATS];
  for (int i = 0; i < good; i++) distances[i] = fabs(times_ms[i] - median);
  for (int i = 1; i < good; i++) { float v = distances[i]; int j = i - 1; while (j >= 0 && distances[j] > v) { distances[j + 1] = distances[j]; j--; } distances[j + 1] = v; }
  float noise = 1.4826 * distances[good / 2];

  Serial.print("   noise test "); Serial.print(name);
  Serial.print(" | n="); Serial.print(good);
  Serial.print(" | median "); Serial.print(median, 2);
  Serial.print(" ms | noise (MAD) "); Serial.print(noise, 2);
  Serial.print(" ms | min "); Serial.print(sorted[0], 2);
  Serial.print(" | max "); Serial.println(sorted[good - 1], 2);
}


void setup() {
  Serial.begin(115200);
  delay(1500);   // give the Serial Monitor time to attach (no endless wait, so the sketch always starts)
  Serial.println("\n=== Proxima Step 5: command probe (test only, nothing is stored) ===");

  nfc.begin();
  if (!nfc.getFirmwareVersion()) {
    Serial.println("[ERROR] PN532 not found. Check wiring and the SPI switches.");
    while (1) delay(100);
  }
  nfc.setPassiveActivationRetries(0xFF);
  nfc.SAMConfig();
#if defined(PROXIMA_PATCH_LEVEL) && (PROXIMA_PATCH_LEVEL == 2)
  Serial.println("library: patched2 (timing in 100 microsecond steps)");
#elif defined(PROXIMA_POLL_US)
  Serial.println("library: patched");
#else
  Serial.println("library: ORIGINAL (1 ms steps, the noise values are not comparable with the dataset)");
#endif
  Serial.println("[READY] Put one expired card flat on the antenna.\n");
}


void loop() {
  static unsigned long lastWaitingPrint = 0;
  if (!nfc.inListPassiveTarget()) {
    if (millis() - lastWaitingPrint > 3000) {   // a sign of life every 3 seconds
      Serial.println("waiting for a card...");
      lastWaitingPrint = millis();
      // The PN532 can stay stuck on the previous card. Radio field off and on, as REACT does in 04_reader_firmware.
      nfc.setRFField(0x00, 0x00);
      delay(100);
      nfc.setRFField(0x00, 0x01);
      delay(50);
    }
    delay(100);
    return;
  }
  Serial.println("----- card present -----");

  // 1) SELECT PPSE
  uint8_t selectPpse[] = {
    0x00, 0xA4, 0x04, 0x00, 0x0E,
    0x32, 0x50, 0x41, 0x59, 0x2E, 0x53, 0x59, 0x53,
    0x2E, 0x44, 0x44, 0x46, 0x30, 0x31, 0x00
  };
  if (!timeApdu("SELECT PPSE", selectPpse, sizeof(selectPpse))) {
    resetField();
    delay(1500);
    return;
  }

  // find the AID (tag 4F) in the PPSE answer
  uint8_t aid[16];
  uint8_t aidLen = 0;
  for (int i = 0; i + 1 < respLen; i++) {
    if (resp[i] == 0x4F && resp[i + 1] > 0 && resp[i + 1] <= 16 && i + 2 + resp[i + 1] <= respLen) {
      aidLen = resp[i + 1];
      memcpy(aid, &resp[i + 2], aidLen);
      break;
    }
  }
  if (aidLen == 0) {
    Serial.println("   (no AID found in the PPSE answer)");
    return;
  }

  // 2) SELECT AID (no Le byte, as for cards 1 to 5; card_6 needs one extra 00 at the end)
  uint8_t selectAid[5 + 16 + 1];
  selectAid[0] = 0x00; selectAid[1] = 0xA4; selectAid[2] = 0x04; selectAid[3] = 0x00;
  selectAid[4] = aidLen;
  memcpy(&selectAid[5], aid, aidLen);
  uint8_t selectAidLen = 5 + aidLen;
  if (!timeApdu("SELECT AID ", selectAid, selectAidLen)) return;
  if (respLen == 2 && resp[0] == 0x67 && resp[1] == 0x00) {   // 6700 = wrong length: card_6 needs a final 00 byte
    selectAid[selectAidLen] = 0x00;
    selectAidLen++;
    Serial.println("   SELECT AID answered 6700, trying again with a final 00 (like card_6)");
    if (!timeApdu("SELECT AID+00", selectAid, selectAidLen)) return;
  }

  // the scheme from the first 5 bytes of the AID (the RID): A000000003 = Visa, A000000004 = Mastercard
  bool isVisa = aidLen >= 5 && aid[0] == 0xA0 && aid[1] == 0x00 && aid[2] == 0x00 && aid[3] == 0x00 && aid[4] == 0x03;
  bool isMastercard = aidLen >= 5 && aid[0] == 0xA0 && aid[1] == 0x00 && aid[2] == 0x00 && aid[3] == 0x00 && aid[4] == 0x04;
  Serial.print("   scheme: ");
  Serial.println(isVisa ? "Visa" : (isMastercard ? "Mastercard" : "other"));

  // keep the PDOL part of the SELECT AID answer for the GPO later (the answer buffer is reused below)
  int pdolDataLen = 0;
  for (int i = 0; i + 2 < respLen; i++) {
    if (resp[i] == 0x9F && resp[i + 1] == 0x38) {
      int pdolLen = resp[i + 2];
      int pos = i + 3;
      int end = pos + pdolLen;
      while (pos < end && pos < respLen) {
        bool twoByteTag = (resp[pos] & 0x1F) == 0x1F;
        pos += twoByteTag ? 2 : 1;
        pdolDataLen += resp[pos];   // length of this tag's value
        pos += 1;
      }
      break;
    }
  }

  // 3) READ RECORD, blind: record 1 of SFI 1 to 4. Read-only. P2 = (SFI << 3) + 4
  Serial.println("   --- READ RECORD before GPO (read-only; 6985 or 6A83 here is normal) ---");
  int recordsThatAnswered = 0;
  bool haveGoodRecord = false;
  uint8_t goodRecord[5];   // the first record that answered 9000, used for the noise test at the end
  for (int sfi = 1; sfi <= 4 && !haveGoodRecord; sfi++) {   // stop at the first record that works: the later ones made some cards stop answering
    for (int record = 1; record <= 1; record++) {   // record 1 only
      uint8_t readRecord[] = {0x00, 0xB2, (uint8_t)record, (uint8_t)((sfi << 3) + 4), 0x00};
      char name[32];
      snprintf(name, sizeof(name), "READ RECORD sfi%d rec%d", sfi, record);
      if (!timeApdu(name, readRecord, sizeof(readRecord))) {
        Serial.println("   (card did not answer, stopping this card)");
        resetField();
        return;
      }
      if (respLen >= 2 && resp[respLen - 2] == 0x90 && resp[respLen - 1] == 0x00) {
        recordsThatAnswered++;
        if (!haveGoodRecord) { memcpy(goodRecord, readRecord, 5); haveGoodRecord = true; }
      }
    }
  }
  Serial.print("   records read before GPO (SW 9000): ");
  Serial.println(recordsThatAnswered);

  // noise test: the same read-only commands 30 times (never GPO). SELECT PPSE first, then SELECT AID again so the card is ready for READ RECORD.
  Serial.println("   --- noise test: 30 repeats of read-only commands ---");
  noiseTest("SELECT PPSE", selectPpse, sizeof(selectPpse));
  timeApdu("SELECT AID (again)", selectAid, selectAidLen);
  if (haveGoodRecord) noiseTest("READ RECORD", goodRecord, 5);
  noiseTest("SELECT AID", selectAid, selectAidLen);

  // 4) GPO: Mastercard only, once, only if you type y
  bool recordsFailed = false;
  if (isVisa) {
    Serial.println("   GPO is BLOCKED on Visa: it would also produce the cryptogram.");
  } else if (!isMastercard) {
    Serial.println("   GPO skipped: scheme not recognised.");
  } else if (askYes("   Send GPO once on this Mastercard (use card_1 only)? Type y to send, anything else to skip.")) {
    if (pdolDataLen > 200) {
      Serial.println("   PDOL data too long, GPO skipped.");
    } else {
      // GPO = 80 A8 00 00 Lc 83 <len> <zero bytes for the PDOL data> 00
      uint8_t gpo[255];
      memset(gpo, 0, sizeof(gpo));
      gpo[0] = 0x80; gpo[1] = 0xA8; gpo[2] = 0x00; gpo[3] = 0x00;
      gpo[4] = pdolDataLen + 2;
      gpo[5] = 0x83;
      gpo[6] = pdolDataLen;
      gpo[7 + pdolDataLen] = 0x00;
      uint8_t gpoLen = 8 + pdolDataLen;

      Serial.println("   --- GPO (once) ---");
      if (timeApdu("GPO", gpo, gpoLen) && respLen >= 2 && resp[respLen - 2] == 0x90 && resp[respLen - 1] == 0x00) {
        // copy the AFL out of the answer before the buffer is reused: format 1 (tag 80) or format 2 (tag 77, then tag 94)
        uint8_t afl[32];
        int aflLen = 0;
        if (resp[0] == 0x80 && respLen >= 8) {
          aflLen = respLen - 2 - 4;
          if (aflLen > 32) aflLen = 32;
          memcpy(afl, &resp[4], aflLen);
        } else if (resp[0] == 0x77) {
          for (int i = 0; i + 1 < respLen; i++) {
            if (resp[i] == 0x94 && resp[i + 1] % 4 == 0 && i + 2 + resp[i + 1] <= respLen) {
              aflLen = resp[i + 1];
              if (aflLen > 32) aflLen = 32;
              memcpy(afl, &resp[i + 2], aflLen);
              break;
            }
          }
        }
        aflLen = aflLen - (aflLen % 4);   // entries are 4 bytes: SFI<<3, first record, last record, offline count

        Serial.print("   records listed by the card (AFL entries): ");
        Serial.println(aflLen / 4);

        int recordsRead = 0;
        for (int entry = 0; entry + 3 < aflLen && recordsRead < 6 && !recordsFailed; entry += 4) {
          int sfi = afl[entry] >> 3;
          for (int record = afl[entry + 1]; record <= afl[entry + 2] && recordsRead < 6 && !recordsFailed; record++) {
            uint8_t readRecord[] = {0x00, 0xB2, (uint8_t)record, (uint8_t)((sfi << 3) + 4), 0x00};
            char name[32];
            snprintf(name, sizeof(name), "READ RECORD sfi%d rec%d", sfi, record);
            if (!timeApdu(name, readRecord, sizeof(readRecord))) {
              Serial.println("   (card did not answer this record; stopping the records, no noise test)");
              resetField();
              recordsFailed = true;
              break;
            }
            recordsRead++;
          }
        }
      }
    }
  } else {
    Serial.println("   GPO skipped.");
  }

  Serial.println("\nRemove the card. Send any character to arm the next card.");
  while (Serial.available()) Serial.read();
  while (!Serial.available()) delay(50);
  while (Serial.available()) Serial.read();

  nfc.setRFField(0x00, 0x00);   // field off and on, so the PN532 forgets the previous card
  delay(100);
  nfc.setRFField(0x00, 0x01);
  delay(50);
  Serial.println("[READY] Put the next expired card flat on the antenna.\n");
}
