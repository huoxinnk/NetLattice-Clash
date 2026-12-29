package main

import (
	"crypto/tls"
	"crypto/x509"
	_ "embed"
	"os"
	"path/filepath"
)

// certifi's Mozilla CA bundle (MPL-2.0). The bundled certifi license is in
// assets/licenses/MPL-2.0.txt and LICENSES/MPL-2.0.txt in the module.
//
//go:embed cacert.pem
var embeddedCACerts []byte

// subscriptionCertPool combines the host system store, Android's system and
// user-added CA directories, and the embedded public CA bundle. A GOOS=linux
// static binary on Android does not load /system/etc/security/cacerts by
// default, so HTTPS subscription downloads would otherwise fail certificate
// verification.
func subscriptionCertPool() *x509.CertPool {
	var pool *x509.CertPool
	if system, err := x509.SystemCertPool(); err == nil && system != nil {
		pool = system
	} else {
		pool = x509.NewCertPool()
	}
	for _, dir := range []string{
		"/system/etc/security/cacerts",
		"/apex/com.android.conscrypt/cacerts",
		"/data/misc/keychain/certs-added",
	} {
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, entry := range entries {
			if entry.IsDir() {
				continue
			}
			data, err := os.ReadFile(filepath.Join(dir, entry.Name()))
			if err == nil {
				pool.AppendCertsFromPEM(data)
			}
		}
	}
	// Always add public roots as a fallback for systems where the platform
	// store is unavailable or moved by an OEM.
	pool.AppendCertsFromPEM(embeddedCACerts)
	return pool
}

func subscriptionTLSConfig() *tls.Config {
	return &tls.Config{RootCAs: subscriptionCertPool()}
}
