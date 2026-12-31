#include "../family_nfc_reader/ScanPolicy.h"
#include <cassert>
#include <cstdio>

int main() {
  const TagUid a{{0x01,0xA2,0x00,0xFF},4}, b{{0x11,0xAA,0x00,0xBB},4};
  char hex[21]; a.hex(hex); assert(strcmp(hex,"01A200FF")==0);
  ScanPolicy scan;
  assert(!scan.observed(a)); assert(!scan.observed(a)); // tag held at boot
  scan.absent(0); scan.absent(350); scan.absent(700);
  assert(!scan.observed(a)); assert(scan.observed(a));
  for (int i=0;i<10000;++i) assert(!scan.observed(a));
  scan.absent(1000); scan.absent(1100); // brief missed reads
  assert(!scan.observed(a)); assert(!scan.observed(a));
  scan.readerFault(); // transport error is not removal
  assert(!scan.observed(a)); assert(!scan.observed(a));
  assert(!scan.observed(b)); assert(scan.observed(b)); // direct change
  assert(!scan.observed(b));
  scan.absent(2000); scan.absent(2350); scan.absent(2700);
  assert(!scan.observed(b)); assert(scan.observed(b)); // same tag re-applied
  scan.readerFault(); scan.absent(3000); scan.absent(3350);
  scan.readerFault(); scan.absent(4000); assert(!scan.observed(b));
  assert(!scan.observed(b));
  RequestBudget budget;
  for (uint32_t i=0;i<16;++i) assert(budget.admit(1000+i*100));
  assert(!budget.admit(60999)); assert(budget.admit(61000));
  budget.rateLimited(61000, 120);
  assert(!budget.admit(180999)); assert(budget.admit(181000));
  RequestBudget rollover;
  uint32_t start = UINT32_MAX-100;
  for (int i=0;i<16;++i) assert(rollover.admit(start+i));
  assert(!rollover.admit(start+59999)); assert(rollover.admit(start+60000));
  std::puts("Scan policy: all assertions passed");
}
