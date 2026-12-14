#pragma once

#include "identitymanager.h"
#include "nvhttp.h"

#include <openssl/x509.h>
#include <openssl/evp.h>

class NvPairingManager
{
public:
    enum PairState
    {
        PAIRED,
        PIN_WRONG,
        FAILED,
        ALREADY_IN_PROGRESS
    };

    explicit NvPairingManager(NvComputer* computer);

    ~NvPairingManager();
    bool prepareCloud(const QString& expectedUuid, const NvAddress& expectedAddress,
                      std::shared_ptr<std::atomic_bool> cancelled, const QString& attempt,
                      std::function<void()> requestSent);

    PairState
    pair(QString appVersion, QString pin, QSslCertificate& serverCert, int certTimeoutMs = 0);

private:
    QByteArray
    generateRandomBytes(int length);

    QByteArray
    saltPin(const QByteArray& salt, QString pin);

    QByteArray
    encrypt(const QByteArray& plaintext, const QByteArray& key);

    QByteArray
    decrypt(const QByteArray& ciphertext, const QByteArray& key);

    QByteArray
    getSignatureFromCert(X509* cert);

    QByteArray
    getSignatureFromPemCert(const QByteArray& certificate);

    bool
    verifySignature(const QByteArray& data, const QByteArray& signature, const QByteArray& serverCertificate);

    QByteArray
    signMessage(const QByteArray& message);

    NvHTTP m_Http;
    QString m_PairingDeviceName = QStringLiteral("roth");
    X509* m_Cert;
    EVP_PKEY* m_PrivateKey;
};
