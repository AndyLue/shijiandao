#!/usr/bin/env bash
# 构建时鉴 DAO Android 安装包（无需 Gradle）
set -euo pipefail
cd "$(dirname "$0")"

SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
BT="${ANDROID_BUILD_TOOLS:-33.0.1}"
BUILD_TOOLS="$SDK/build-tools/$BT"
PLATFORM="$SDK/platforms/android-33/android.jar"
AAPT2="$BUILD_TOOLS/aapt2"
D8="$BUILD_TOOLS/d8"
ZIPALIGN="$BUILD_TOOLS/zipalign"
APKSIGNER="$BUILD_TOOLS/apksigner"

for f in "$AAPT2" "$D8" "$ZIPALIGN" "$APKSIGNER" "$PLATFORM"; do
  [ -e "$f" ] || { echo "缺少构建工具: $f"; exit 1; }
done

rm -rf build/gen build/classes build/dex
mkdir -p build/gen build/classes build/dex

echo "1/6 编译资源"
"$AAPT2" compile --dir res -o build/res.zip

echo "2/6 链接清单"
"$AAPT2" link \
  -o build/app-unsigned.apk \
  -I "$PLATFORM" \
  --manifest AndroidManifest.xml \
  --java build/gen \
  --min-sdk-version 23 \
  --target-sdk-version 33 \
  --version-code 3 \
  --version-name 1.0.2 \
  build/res.zip

echo "3/6 编译 Java"
javac -encoding UTF-8 -source 8 -target 8 -bootclasspath "$PLATFORM" \
  -d build/classes \
  $(find java build/gen -name '*.java')

echo "4/6 dex"
"$D8" --lib "$PLATFORM" --min-api 23 --output build/dex \
  $(find build/classes -name '*.class')
(cd build/dex && zip -q -j ../app-unsigned.apk classes.dex)

echo "5/6 对齐"
"$ZIPALIGN" -f -p 4 build/app-unsigned.apk build/app-aligned.apk

echo "6/6 签名"
KEYSTORE="keystore.jks"
PASSFILE="keystore.pass"
if [ ! -f "$KEYSTORE" ]; then
  PASS="$(openssl rand -hex 20)"
  printf '%s' "$PASS" > "$PASSFILE"
  chmod 600 "$PASSFILE"
  keytool -genkeypair -noprompt \
    -keystore "$KEYSTORE" -alias shijiandao \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass "$PASS" -keypass "$PASS" \
    -dname "CN=Shijiandao, OU=Mobile, O=Xjdao, L=Dali, ST=Yunnan, C=CN" >/dev/null
  chmod 600 "$KEYSTORE"
fi
[ -f "$PASSFILE" ] || { echo "缺少 $PASSFILE"; exit 1; }
PASS="$(cat "$PASSFILE")"
KS_PASS="$PASS" "$APKSIGNER" sign \
  --ks "$KEYSTORE" \
  --ks-key-alias shijiandao \
  --ks-pass env:KS_PASS \
  --key-pass env:KS_PASS \
  --out build/shijiandao-1.0.2.apk \
  build/app-aligned.apk

"$APKSIGNER" verify --verbose --print-certs build/shijiandao-1.0.2.apk
echo
ls -lh build/shijiandao-1.0.2.apk
