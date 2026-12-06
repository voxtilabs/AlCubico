#include <Arduino.h>
#include <Preferences.h>
#include <WiFi.h>
#include <driver/ledc.h>
#include <driver/rtc_io.h>
#include <esp_camera.h>
#include <esp_sleep.h>
#include <time.h>

#include "aws_iot.h"

namespace {
constexpr unsigned long kReconnectInterval = 15000;
constexpr size_t kMaxCredentialLine = 3950;
constexpr size_t kMaxPhotoBytes = 120 * 1024;
constexpr unsigned long kTestInterval = 30000;
constexpr unsigned long kAlignmentInterval = 10000;
constexpr unsigned long kAwakeLimit = 24000;
constexpr uint64_t kUsPerMs = 1000;
constexpr time_t kEarliestClock = 1704067200;
constexpr int kPhotoHours[] = {9, 13, 17};
constexpr time_t kDailyRetryWindow = 5 * 60;
constexpr char kTimezone[] = "<-04>4<-03>,M9.1.6/24,M4.1.6/24";
constexpr gpio_num_t kCameraPowerDown = GPIO_NUM_32;
constexpr gpio_num_t kFlashLed = GPIO_NUM_4;
constexpr unsigned kFlashPercent = 1;
constexpr uint32_t kFlashDuty = (255 * kFlashPercent + 50) / 100;
constexpr ledc_channel_t kFlashChannel = LEDC_CHANNEL_2;
constexpr int kInitialJpegQuality = 6;
constexpr int kJpegSizeRetries[] = {9, 12, 16, 21};
Preferences preferences;
String ssid;
String password;
String input;
bool inputOverflow = false;
bool wifiConnected = false;
bool pendingWifiConfig = false;
bool dailySchedule = false;
bool alignmentMode = false;
bool clockStarted = false;
bool cycleActive = false;
bool flashReady = false;
unsigned long lastConnectAttempt = 0;
unsigned long cycleStarted = 0;
unsigned long lastAlignmentAttempt = 0;
time_t lastDailyCapture = 0;
time_t captureId = 0;
size_t photoLength = 0;
int photoMessageId = -1;

bool configureFlash() {
    ledc_timer_config_t timer = {};
    timer.speed_mode = LEDC_LOW_SPEED_MODE;
    timer.duty_resolution = LEDC_TIMER_8_BIT;
    timer.timer_num = LEDC_TIMER_1;
    timer.freq_hz = 5000;
    timer.clk_cfg = LEDC_AUTO_CLK;
    if (ledc_timer_config(&timer) != ESP_OK) {
        return false;
    }

    ledc_channel_config_t channel = {};
    channel.gpio_num = kFlashLed;
    channel.speed_mode = LEDC_LOW_SPEED_MODE;
    channel.channel = kFlashChannel;
    channel.timer_sel = LEDC_TIMER_1;
    return ledc_channel_config(&channel) == ESP_OK;
}

void setFlash(uint32_t duty) {
    if (flashReady) {
        ledc_set_duty(LEDC_LOW_SPEED_MODE, kFlashChannel, duty);
        ledc_update_duty(LEDC_LOW_SPEED_MODE, kFlashChannel);
    }
}

void discardCameraFrame() {
    camera_fb_t* frame = esp_camera_fb_get();
    if (frame) {
        esp_camera_fb_return(frame);
    }
}

bool usablePhoto(const camera_fb_t* frame) {
    return frame && frame->format == PIXFORMAT_JPEG && frame->len >= 4 && frame->len <= kMaxPhotoBytes &&
        frame->buf[0] == 0xff && frame->buf[1] == 0xd8;
}

int capturePhoto(bool diagnostic = false) {
    // AI-Thinker ESP32-CAM pin map.
    camera_config_t config = {};
    config.pin_pwdn = kCameraPowerDown;
    config.pin_reset = -1;
    config.pin_xclk = 0;
    config.pin_sccb_sda = 26;
    config.pin_sccb_scl = 27;
    config.pin_d0 = 5;
    config.pin_d1 = 18;
    config.pin_d2 = 19;
    config.pin_d3 = 21;
    config.pin_d4 = 36;
    config.pin_d5 = 39;
    config.pin_d6 = 34;
    config.pin_d7 = 35;
    config.pin_vsync = 25;
    config.pin_href = 23;
    config.pin_pclk = 22;
    config.xclk_freq_hz = 20000000;
    config.pixel_format = PIXFORMAT_JPEG;
    const bool hasPsram = psramFound();
    config.frame_size = hasPsram ? FRAMESIZE_UXGA : FRAMESIZE_VGA;
    config.jpeg_quality = kInitialJpegQuality;
    config.fb_count = 1;
    config.fb_location = hasPsram ? CAMERA_FB_IN_PSRAM : CAMERA_FB_IN_DRAM;
    config.grab_mode = CAMERA_GRAB_WHEN_EMPTY;

    esp_err_t result = esp_camera_init(&config);
    if (result != ESP_OK) {
        Serial.printf("CAMERA_ERROR 0x%x\n", result);
        return -1;
    }

    sensor_t* sensor = esp_camera_sensor_get();
    if (!sensor) {
        esp_camera_deinit();
        Serial.println("CAMERA_SENSOR_ERROR");
        return -1;
    }
    Serial.printf("CAMERA_SENSOR 0x%04x PSRAM %s\n", sensor->id.PID, hasPsram ? "yes" : "no");
    sensor->set_special_effect(sensor, 0);
    sensor->set_whitebal(sensor, 1);
    sensor->set_wb_mode(sensor, 0);
    sensor->set_awb_gain(sensor, 1);
    sensor->set_exposure_ctrl(sensor, 1);
    sensor->set_gain_ctrl(sensor, 1);
    sensor->set_ae_level(sensor, 1);
    sensor->set_saturation(sensor, -1);

    // Drop queued frames while exposure and white balance settle.
    discardCameraFrame();
    setFlash(kFlashDuty);
    delay(600);
    discardCameraFrame();
    delay(400);
    discardCameraFrame();
    camera_fb_t* frame = esp_camera_fb_get();

    for (int quality : kJpegSizeRetries) {
        if (!frame || frame->len <= kMaxPhotoBytes) {
            break;
        }
        esp_camera_fb_return(frame);
        frame = nullptr;
        if (sensor->set_quality(sensor, quality) == 0) {
            discardCameraFrame();
            frame = esp_camera_fb_get();
        }
    }
    if (!usablePhoto(frame)) {
        if (frame) {
            esp_camera_fb_return(frame);
        }
        frame = nullptr;
        if (sensor->set_framesize(sensor, hasPsram ? FRAMESIZE_HD : FRAMESIZE_QVGA) == 0 &&
            sensor->set_quality(sensor, 17) == 0) {
            discardCameraFrame();
            frame = esp_camera_fb_get();
        }
    }
    setFlash(0);

    int messageId = -1;
    if (usablePhoto(frame)) {
        photoLength = frame->len;
        Serial.printf("PHOTO_SETTINGS JPEG %u FLASH %u%%\n", sensor->status.quality, flashReady ? kFlashPercent : 0);
        Serial.printf("PHOTO_CAPTURED %lld %ux%u %u bytes\n",
                      static_cast<long long>(captureId), frame->width, frame->height, frame->len);
        messageId = diagnostic ? 0 : awsIot::publishPhoto(frame->buf, frame->len, captureId);
    } else {
        Serial.println("PHOTO_CAPTURE_ERROR");
    }
    if (frame) {
        esp_camera_fb_return(frame);
    }
    esp_camera_deinit();
    return messageId;
}

void connectWifi() {
    lastConnectAttempt = millis();
    Serial.printf("WIFI_CONNECTING [%s]\n", ssid.c_str());
    WiFi.begin(ssid.c_str(), password.c_str());
}

void provisionWifi(const String& command) {
    const String prefix = "SET_WIFI\t";
    if (!command.startsWith(prefix)) {
        return;
    }

    int separator = command.indexOf('\t', prefix.length());
    if (separator < 0) {
        Serial.println("WIFI_CONFIG_INVALID");
        return;
    }

    String newSsid = command.substring(prefix.length(), separator);
    String newPassword = command.substring(separator + 1);
    if (newSsid.isEmpty() || newSsid.length() > 32 || newPassword.length() < 8 ||
        newPassword.length() > 63 || newPassword.indexOf('\t') >= 0) {
        Serial.println("WIFI_CONFIG_INVALID");
        return;
    }

    ssid = newSsid;
    password = newPassword;
    pendingWifiConfig = true;
    wifiConnected = false;
    WiFi.disconnect();
    connectWifi();
}

bool setSchedule(const String& command) {
    if (command == "SET_SCHEDULE\tALIGN") {
        alignmentMode = true;
        lastAlignmentAttempt = millis() - kAlignmentInterval;
        Serial.println("SCHEDULE ALIGN_10S");
        return true;
    }
    if (command != "SET_SCHEDULE\tTEST" && command != "SET_SCHEDULE\tDAILY") {
        return false;
    }
    bool newSchedule = command.endsWith("DAILY");
    if (!preferences.putBool("daily", newSchedule)) {
        Serial.println("SCHEDULE_STORAGE_ERROR");
        return true;
    }
    dailySchedule = newSchedule;
    alignmentMode = false;
    cycleActive = false;
    Serial.printf("SCHEDULE %s\n", dailySchedule ? "DAILY" : "TEST_30S");
    return true;
}

bool verifyHardware(const String& command);

void pollSerial() {
    while (Serial.available()) {
        char character = Serial.read();
        if (character == '\n') {
            if (!inputOverflow && !awsIot::handleCommand(input, preferences) && !setSchedule(input) &&
                !verifyHardware(input)) {
                provisionWifi(input);
            }
            input = "";
            inputOverflow = false;
        } else if (character != '\r') {
            if (input.length() < kMaxCredentialLine) {
                input += character;
            } else {
                inputOverflow = true;
            }
        }
    }
}

struct DailyTiming {
    time_t due;
    time_t next;
};

DailyTiming dailyTiming(time_t now) {
    struct tm local = {};
    localtime_r(&now, &local);
    DailyTiming timing = {};
    for (int hour : kPhotoHours) {
        struct tm slot = local;
        slot.tm_hour = hour;
        slot.tm_min = 0;
        slot.tm_sec = 0;
        slot.tm_isdst = -1;
        const time_t timestamp = mktime(&slot);
        if (timestamp > now) {
            timing.next = timestamp;
            break;
        }
        if (now - timestamp < kDailyRetryWindow && timestamp != lastDailyCapture) {
            timing.due = timestamp;
        }
    }
    if (!timing.next) {
        ++local.tm_mday;
        local.tm_hour = kPhotoHours[0];
        local.tm_min = 0;
        local.tm_sec = 0;
        local.tm_isdst = -1;
        timing.next = mktime(&local);
    }
    return timing;
}

void deepSleep(time_t wakeTime = 0, bool diagnostic = false) {
    awsIot::stop();
    WiFi.mode(WIFI_OFF);
    rtc_gpio_init(kCameraPowerDown);
    rtc_gpio_set_direction(kCameraPowerDown, RTC_GPIO_MODE_OUTPUT_ONLY);
    rtc_gpio_set_level(kCameraPowerDown, 1);
    rtc_gpio_hold_en(kCameraPowerDown);
    if (flashReady) {
        ledc_stop(LEDC_LOW_SPEED_MODE, kFlashChannel, 0);
    }
    rtc_gpio_init(kFlashLed);
    rtc_gpio_set_direction(kFlashLed, RTC_GPIO_MODE_OUTPUT_ONLY);
    rtc_gpio_set_level(kFlashLed, 0);
    rtc_gpio_hold_en(kFlashLed);

    uint64_t sleepMs = 1000;
    if (dailySchedule && !diagnostic) {
        time_t now = time(nullptr);
        sleepMs = !wakeTime ? 60000 : (wakeTime > now ? uint64_t(wakeTime - now) * 1000 : 1000);
    } else {
        const unsigned long elapsed = millis() - cycleStarted;
        if (elapsed < kTestInterval - 1000) {
            sleepMs = kTestInterval - elapsed;
        }
    }
    Serial.printf("DEEP_SLEEP %llu ms\n", static_cast<unsigned long long>(sleepMs));
    Serial.flush();
    esp_sleep_enable_timer_wakeup(sleepMs * kUsPerMs);
    esp_deep_sleep_start();
}

bool verifyHardware(const String& command) {
    if (command != "VERIFY_HARDWARE" || awsIot::configured()) {
        return false;
    }
    cycleStarted = millis();
    if (capturePhoto(true) >= 0) {
        Serial.println("HARDWARE_JPEG_OK");
        deepSleep(0, true);
    }
    return true;
}

void runPhotoCycle() {
    if (ssid.isEmpty() || !awsIot::configured()) {
        return;
    }
    if (!cycleActive) {
        cycleStarted = millis();
        cycleActive = true;
    }
    if (wifiConnected && !clockStarted) {
        configTzTime(kTimezone, "time.aws.com", "pool.ntp.org");
        clockStarted = true;
    }

    const time_t now = time(nullptr);
    if (now >= kEarliestClock) {
        DailyTiming timing = {};
        const bool scheduledDaily = dailySchedule && !alignmentMode;
        if (scheduledDaily) {
            timing = dailyTiming(now);
            if (!timing.due && photoMessageId < 0) {
                deepSleep(timing.next);
            }
        }
        if (wifiConnected) {
            awsIot::start();
            const bool ready = !alignmentMode || millis() - lastAlignmentAttempt >= kAlignmentInterval;
            if (awsIot::connected() && photoMessageId < 0 && ready) {
                if (alignmentMode) lastAlignmentAttempt = millis();
                captureId = scheduledDaily ? timing.due : now;
                photoMessageId = capturePhoto();
                if (photoMessageId < 0) {
                    Serial.println("PHOTO_PUBLISH_ERROR");
                    if (!alignmentMode) deepSleep();
                }
            }
        }
        if (awsIot::acknowledged(photoMessageId)) {
            if (scheduledDaily) {
                lastDailyCapture = captureId;
                if (!preferences.putULong64("last_slot", lastDailyCapture)) {
                    Serial.println("SCHEDULE_STORAGE_ERROR");
                }
            }
            Serial.printf("PHOTO_SENT %lld %u bytes\n", static_cast<long long>(captureId), photoLength);
            if (!alignmentMode) deepSleep(timing.next);
            photoMessageId = -1;
        }
    }
    if (alignmentMode) {
        if (photoMessageId >= 0 && millis() - lastAlignmentAttempt >= kAwakeLimit) {
            Serial.println("PHOTO_CYCLE_TIMEOUT");
            awsIot::stop();
            photoMessageId = -1;
        }
    } else if (millis() - cycleStarted >= kAwakeLimit) {
        Serial.println("PHOTO_CYCLE_TIMEOUT");
        deepSleep();
    }
}
}  // namespace

void setup() {
    Serial.setRxBufferSize(4096);
    Serial.begin(115200);
    const bool timerWake = esp_sleep_get_wakeup_cause() == ESP_SLEEP_WAKEUP_TIMER;
    rtc_gpio_hold_dis(kCameraPowerDown);
    rtc_gpio_deinit(kCameraPowerDown);
    rtc_gpio_hold_dis(kFlashLed);
    rtc_gpio_deinit(kFlashLed);
    pinMode(kFlashLed, OUTPUT);
    digitalWrite(kFlashLed, LOW);
    flashReady = kFlashPercent > 0 && configureFlash();
    Serial.printf("ESP32CAM_PHOTO_READY %s\n", timerWake ? "TIMER" : "RESET");
    WiFi.persistent(false);
    WiFi.mode(WIFI_STA);
    if (preferences.begin("bridge", false)) {
        dailySchedule = preferences.getBool("daily", false);
        lastDailyCapture = preferences.getULong64("last_slot", 0);
        String savedWifi = preferences.getString("wifi", "");
        int separator = savedWifi.indexOf('\t');
        if (separator > 0) {
            ssid = savedWifi.substring(0, separator);
            password = savedWifi.substring(separator + 1);
        }
    } else {
        Serial.println("WIFI_STORAGE_ERROR");
    }
    awsIot::setup(preferences);
    Serial.printf("SCHEDULE %s\n", dailySchedule ? "DAILY" : "TEST_30S");
    if (ssid.isEmpty()) {
        Serial.println("WIFI_NOT_CONFIGURED");
    } else {
        connectWifi();
    }
}

void loop() {
    pollSerial();
    if (WiFi.status() == WL_CONNECTED) {
        if (!wifiConnected) {
            wifiConnected = true;
            Serial.printf("WIFI_OK %s RSSI %d dBm\n", WiFi.localIP().toString().c_str(), WiFi.RSSI());
            if (pendingWifiConfig) {
                const String credentials = ssid + '\t' + password;
                Serial.println(preferences.putString("wifi", credentials) ? "WIFI_CONFIG_SAVED" : "WIFI_STORAGE_ERROR");
                pendingWifiConfig = false;
            }
        }
    } else {
        wifiConnected = false;
        if (!ssid.isEmpty() && millis() - lastConnectAttempt >= kReconnectInterval) {
            connectWifi();
        }
    }
    runPhotoCycle();
    delay(10);
}
