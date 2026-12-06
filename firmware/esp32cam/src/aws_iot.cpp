#include "aws_iot.h"
#include "amazon_root_ca.h"

#include <atomic>
#include <esp_idf_version.h>
#include <esp_system.h>
#if ESP_IDF_VERSION_MAJOR >= 5
#include <esp_mac.h>
#endif
#include <mqtt_client.h>

namespace awsIot {
namespace {
const String kConfigPrefix = "SET_AWS\t";
const String kAl3ConfigPrefix = "SET_AL3_AWS\t";
constexpr char kAl3ClientId[] = "al3-meter-01";
String deviceId;
String mqttClientId;
String photoTopic;
String endpoint;
String certificate;
String privateKey;
esp_mqtt_client_handle_t client = nullptr;
std::atomic<bool> brokerConnected(false);
std::atomic<int> publishedMessageId(-1);

bool parseConfig(const String& record, String& host, String& cert, String& key) {
    int first = record.indexOf('\t');
    int second = record.indexOf('\t', first + 1);
    if (first < 1 || second <= first + 1) {
        return false;
    }

    host = record.substring(0, first);
    cert = record.substring(first + 1, second);
    key = record.substring(second + 1);
    cert.replace('|', '\n');
    key.replace('|', '\n');
    for (char character : host) {
        if (!isLowerCase(character) && !isDigit(character) && character != '-' && character != '.') {
            return false;
        }
    }
    return host.indexOf("-ats.iot.") > 0 &&
        (host.endsWith(".amazonaws.com") || host.endsWith(".amazonaws.com.cn")) &&
        cert.startsWith("-----BEGIN CERTIFICATE-----\n") &&
        (key.startsWith("-----BEGIN PRIVATE KEY-----\n") || key.startsWith("-----BEGIN RSA PRIVATE KEY-----\n") ||
         key.startsWith("-----BEGIN EC PRIVATE KEY-----\n"));
}

void mqttEvent(void*, esp_event_base_t, int32_t eventId, void* eventData) {
    switch (eventId) {
        case MQTT_EVENT_CONNECTED:
            brokerConnected = true;
            Serial.println("MQTT_CONNECTED");
            break;
        case MQTT_EVENT_DISCONNECTED:
            brokerConnected = false;
            Serial.println("MQTT_DISCONNECTED");
            break;
        case MQTT_EVENT_PUBLISHED: {
            auto event = static_cast<esp_mqtt_event_handle_t>(eventData);
            publishedMessageId = event->msg_id;
            Serial.printf("MQTT_PUBACK %d\n", event->msg_id);
            break;
        }
        case MQTT_EVENT_ERROR: {
            auto event = static_cast<esp_mqtt_event_handle_t>(eventData);
            if (event->error_handle) {
                Serial.printf("MQTT_ERROR %d TLS 0x%x BROKER %d\n", event->error_handle->error_type,
                              event->error_handle->esp_tls_last_esp_err, event->error_handle->connect_return_code);
            }
            break;
        }
    }
}

void startClient() {
    esp_mqtt_client_config_t config = {};
#if ESP_IDF_VERSION_MAJOR >= 5
    config.broker.address.hostname = endpoint.c_str();
    config.broker.address.port = 8883;
    config.broker.address.transport = MQTT_TRANSPORT_OVER_SSL;
    config.broker.verification.certificate = kAmazonRootCA1;
    config.credentials.client_id = mqttClientId.c_str();
    config.credentials.authentication.certificate = certificate.c_str();
    config.credentials.authentication.key = privateKey.c_str();
    config.network.timeout_ms = 6500;
#else
    config.host = endpoint.c_str();
    config.port = 8883;
    config.transport = MQTT_TRANSPORT_OVER_SSL;
    config.client_id = mqttClientId.c_str();
    config.cert_pem = kAmazonRootCA1;
    config.client_cert_pem = certificate.c_str();
    config.client_key_pem = privateKey.c_str();
    config.network_timeout_ms = 6500;
#endif
    client = esp_mqtt_client_init(&config);
    if (!client || esp_mqtt_client_register_event(client, MQTT_EVENT_ANY, mqttEvent, nullptr) != ESP_OK ||
        esp_mqtt_client_start(client) != ESP_OK) {
        if (client) {
            esp_mqtt_client_destroy(client);
            client = nullptr;
        }
        Serial.println("MQTT_START_ERROR");
    }
}

void selectIdentity(bool al3, String host, String cert, String key) {
    stop();
    mqttClientId = al3 ? String(kAl3ClientId) : deviceId;
    photoTopic = "devices/" + mqttClientId + "/photo/";
    endpoint = std::move(host);
    certificate = std::move(cert);
    privateKey = std::move(key);
    Serial.printf("AWS_PROFILE %s\n", mqttClientId.c_str());
}
}  // namespace

void setup(Preferences& preferences) {
    uint8_t mac[6] = {};
    if (esp_read_mac(mac, ESP_MAC_WIFI_STA) != ESP_OK) {
        Serial.println("DEVICE_ID_ERROR");
        return;
    }
    char name[24];
    snprintf(name, sizeof(name), "esp32cam-%02x%02x%02x%02x%02x%02x", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
    deviceId = name;
    Serial.printf("DEVICE_ID %s\n", deviceId.c_str());
    String host, cert, key;
    if (preferences.getBool("aws_use_al3", false) &&
        parseConfig(preferences.getString("aws-al3", ""), host, cert, key)) {
        selectIdentity(true, std::move(host), std::move(cert), std::move(key));
        return;
    }
    const String savedConfig = preferences.getString("aws", "");
    if (parseConfig(savedConfig, host, cert, key)) {
        selectIdentity(false, std::move(host), std::move(cert), std::move(key));
    } else if (!savedConfig.isEmpty()) {
        Serial.println("AWS_CONFIG_INVALID");
    }
}

bool handleCommand(const String& command, Preferences& preferences) {
    if (command == "DEVICE_ID") {
        Serial.printf("DEVICE_ID %s\n", deviceId.c_str());
        return true;
    }
    const bool al3 = command.startsWith(kAl3ConfigPrefix);
    if (!al3 && !command.startsWith(kConfigPrefix)) {
        return false;
    }

    String host, cert, key;
    const String record = command.substring(al3 ? kAl3ConfigPrefix.length() : kConfigPrefix.length());
    if (!parseConfig(record, host, cert, key)) {
        Serial.println("AWS_CONFIG_INVALID");
        return true;
    }
    if (!preferences.putString(al3 ? "aws-al3" : "aws", record) ||
        !preferences.putBool("aws_use_al3", al3)) {
        Serial.println("AWS_STORAGE_ERROR");
        return true;
    }
    selectIdentity(al3, std::move(host), std::move(cert), std::move(key));
    Serial.println("AWS_CONFIG_SAVED");
    return true;
}

bool configured() {
    return !mqttClientId.isEmpty() && !endpoint.isEmpty();
}

bool connected() {
    return brokerConnected;
}

void start() {
    if (!client && configured()) {
        startClient();
    }
}

void stop() {
    if (client) {
        esp_mqtt_client_stop(client);
        esp_mqtt_client_destroy(client);
        client = nullptr;
    }
    brokerConnected = false;
    publishedMessageId = -1;
}

int publishPhoto(const uint8_t* bytes, size_t length, uint64_t captureId) {
    if (!client || !brokerConnected) {
        return -1;
    }
    char id[24];
    snprintf(id, sizeof(id), "%llu", static_cast<unsigned long long>(captureId));
    String topic = photoTopic + id;
    return esp_mqtt_client_enqueue(client, topic.c_str(), reinterpret_cast<const char*>(bytes), length, 1, 0, true);
}

bool acknowledged(int messageId) {
    return messageId >= 0 && publishedMessageId == messageId;
}
}  // namespace awsIot
