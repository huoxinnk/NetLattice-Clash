package main

import (
	"os"
	"strings"
)

func loadOrCreateSecret() (string, error) {
	data, err := os.ReadFile(paths.SecretFile)
	if err == nil {
		secret := strings.TrimSpace(string(data))
		if secret != "" {
			return secret, nil
		}
	} else if !os.IsNotExist(err) {
		return "", err
	}
	secret, err := randomHex(24)
	if err != nil {
		return "", err
	}
	if err := atomicWriteFile(paths.SecretFile, []byte(secret+"\n"), 0o600); err != nil {
		return "", err
	}
	return secret, nil
}
