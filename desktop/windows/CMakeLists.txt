cmake_minimum_required(VERSION 3.24)
project(FolioDesktop VERSION 0.10.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT WIN32)
  message(FATAL_ERROR "desktop/windows/CMakeLists.txt targets Windows (Win32 + WebView2).")
endif()

option(FOLIO_ENABLE_WEBVIEW2 "Link against Microsoft Edge WebView2 SDK when available" ON)

set(FOLIO_SOURCES
  src/main.cpp
  src/BridgeProtocol.h
  src/RuntimeSupervisor.h
  Resources/Folio.rc
)

add_executable(Folio WIN32 ${FOLIO_SOURCES})

target_compile_definitions(Folio PRIVATE
  UNICODE
  _UNICODE
  WIN32_LEAN_AND_MEAN
  NOMINMAX
  FOLIO_APP_VERSION="${PROJECT_VERSION}"
)

target_link_libraries(Folio PRIVATE
  user32
  shell32
  ole32
  shlwapi
  dwmapi
  winhttp
)

# Attach PerMonitorV2 DPI & Windows 10/11 compatibility manifest.
if(MSVC)
  target_link_options(Folio PRIVATE
    "/MANIFEST:EMBED"
    "/MANIFESTINPUT:${CMAKE_CURRENT_SOURCE_DIR}/Resources/app.manifest"
  )
endif()

# Locate Microsoft.Web.WebView2 NuGet package via -DWEBVIEW2_SDK_DIR=... or environment.
if(FOLIO_ENABLE_WEBVIEW2)
  if(NOT DEFINED WEBVIEW2_SDK_DIR AND DEFINED ENV{WEBVIEW2_SDK_DIR})
    set(WEBVIEW2_SDK_DIR "$ENV{WEBVIEW2_SDK_DIR}")
  endif()

  if(DEFINED WEBVIEW2_SDK_DIR AND EXISTS "${WEBVIEW2_SDK_DIR}/build/native/include/WebView2.h")
    if(CMAKE_SIZEOF_VOID_P EQUAL 8)
      if(CMAKE_SYSTEM_PROCESSOR MATCHES "ARM64|arm64")
        set(WV2_ARCH "arm64")
      else()
        set(WV2_ARCH "x64")
      endif()
    else()
      set(WV2_ARCH "x86")
    endif()

    target_compile_definitions(Folio PRIVATE FOLIO_HAS_WEBVIEW2=1)
    target_include_directories(Folio PRIVATE "${WEBVIEW2_SDK_DIR}/build/native/include")
    target_link_libraries(Folio PRIVATE "${WEBVIEW2_SDK_DIR}/build/native/${WV2_ARCH}/WebView2LoaderStatic.lib")
    message(STATUS "Folio Windows: linked WebView2 static loader (${WV2_ARCH})")
  else()
    message(WARNING "WEBVIEW2_SDK_DIR not set; building scaffold without WebView2 headers. Pass -DWEBVIEW2_SDK_DIR=<path> for full build.")
  endif()
endif()

# Stage shared instant splash UI next to Folio.exe.
add_custom_command(TARGET Folio POST_BUILD
  COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_FILE_DIR:Folio>/web"
  COMMAND ${CMAKE_COMMAND} -E copy_directory
    "${CMAKE_CURRENT_SOURCE_DIR}/../shared/splash"
    "$<TARGET_FILE_DIR:Folio>/web"
  COMMENT "Staging shared splash assets into $<TARGET_FILE_DIR:Folio>/web"
)
