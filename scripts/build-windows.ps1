Write-Host "Building Windows NSIS (.exe) installer..." -ForegroundColor Green

# 统一只产出 NSIS (.exe) 安装包，配合固定 installMode 与升级识别实现同目录无感覆盖升级
npm run tauri build -- --bundles nsis --target x86_64-pc-windows-msvc
