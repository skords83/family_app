#pragma once
#include <stdint.h>
#include <stddef.h>
#include <string.h>

// No Arduino dependencies: the same decision logic runs in host-side tests.
struct TagUid {
  uint8_t bytes[10]{};
  uint8_t length = 0;
  bool valid() const { return length == 4 || length == 7 || length == 10; }
  bool operator==(const TagUid& other) const {
    return length == other.length && memcmp(bytes, other.bytes, length) == 0;
  }
  void hex(char out[21]) const {
    const char digits[] = "0123456789ABCDEF";
    if (!valid()) { out[0] = 0; return; }
    for (uint8_t i = 0; i < length; ++i) {
      out[i * 2] = digits[bytes[i] >> 4];
      out[i * 2 + 1] = digits[bytes[i] & 15];
    }
    out[length * 2] = 0;
  }
};

class ScanPolicy {
 public:
  // After boot, insist on an empty field before granting; never replay a
  // tag left on the reader during watchdog reset or power loss.
  static constexpr uint32_t removalMs = 700;
  bool observed(const TagUid& uid) {
    misses_ = 0;
    if (!uid.valid()) { candidate_ = {}; return false; }
    if (!armed_ || uid == held_) { candidate_ = {}; return false; }
    if (!(uid == candidate_)) { candidate_ = uid; return false; }
    held_ = uid; candidate_ = {};
    return true; // exactly one attempt; caller may discard, never queue
  }
  void absent(uint32_t now) {
    candidate_ = {};
    if (!misses_) since_ = now;
    if (misses_ < 3) ++misses_;
    if (misses_ >= 3 && uint32_t(now - since_) >= removalMs) {
      held_ = {};
      armed_ = true;
    }
  }
  void readerFault() { candidate_ = {}; misses_ = 0; } // not proof of removal
 private:
  TagUid held_{}, candidate_{};
  uint32_t since_ = 0;
  uint8_t misses_ = 0;
  bool armed_ = false;
};

class RequestBudget {
 public:
  // 16 attempts per rolling minute, below the backend's shared 20/min limit.
  // Reserve some headroom for other auth requests sharing the same IP.
  static constexpr size_t capacity = 16;
  bool admit(uint32_t now) {
    if (blocked_) {
      if (uint32_t(now - blockedAt_) < blockMs_) return false;
      blocked_ = false;
    }
    while (count_ && uint32_t(now - sent_[head_]) >= 60000) {
      head_ = (head_ + 1) % capacity; --count_;
    }
    if (count_ == capacity) return false;
    sent_[(head_ + count_) % capacity] = now;
    ++count_;
    return true;
  }
  void rateLimited(uint32_t now, uint32_t retrySeconds) {
    if (retrySeconds < 60) retrySeconds = 60;
    if (retrySeconds > 3600) retrySeconds = 3600;
    blockedAt_ = now; blockMs_ = retrySeconds * 1000; blocked_ = true;
  }
 private:
  uint32_t sent_[capacity]{}, blockedAt_ = 0, blockMs_ = 0;
  size_t head_ = 0, count_ = 0;
  bool blocked_ = false;
};
