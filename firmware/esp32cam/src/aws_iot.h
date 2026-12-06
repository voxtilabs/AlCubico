#pragma once

#include <Arduino.h>
#include <Preferences.h>

namespace awsIot {
void setup(Preferences& preferences);
bool handleCommand(const String& command, Preferences& preferences);
bool configured();
bool connected();
void start();
void stop();
int publishPhoto(const uint8_t* bytes, size_t length, uint64_t captureId);
bool acknowledged(int messageId);
}
