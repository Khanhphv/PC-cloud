#pragma once

#include <QJsonDocument>
#include <QJsonObject>
#include <QSettings>
#include <QUuid>
#include <QRandomGenerator>

inline QJsonObject pcCloudIdentity(QSettings& settings)
{
    const QString key = QStringLiteral("pccloud/deviceIdentity");
    if (settings.contains(key)) {
        return QJsonDocument::fromJson(settings.value(key).toByteArray()).object();
    }
    QByteArray token;
    for (int i = 0; i < 8; ++i) {
        token += QByteArray::number(QRandomGenerator::system()->generate(), 16).rightJustified(8, '0');
    }
    QJsonObject identity{
        {"client_id", QUuid::createUuid().toString(QUuid::WithoutBraces)},
        {"token", QString::fromLatin1(token)}
    };
    settings.setValue(key, QJsonDocument(identity).toJson(QJsonDocument::Compact));
    settings.sync();
    return settings.status() == QSettings::NoError ? identity : QJsonObject{};
}
