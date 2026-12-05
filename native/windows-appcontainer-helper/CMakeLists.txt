cmake_minimum_required(VERSION 3.20)
project(cobun_windows_sandbox_helper LANGUAGES CXX)

add_executable(cobun-windows-sandbox-helper main.cpp)
target_compile_features(cobun-windows-sandbox-helper PRIVATE cxx_std_17)
target_compile_definitions(cobun-windows-sandbox-helper PRIVATE UNICODE _UNICODE NOMINMAX)
target_link_libraries(cobun-windows-sandbox-helper PRIVATE Userenv Advapi32 Shell32)

add_executable(cobun-windows-sandbox-probe sandbox_probe.cpp)
target_compile_features(cobun-windows-sandbox-probe PRIVATE cxx_std_17)
if (MSVC)
  target_compile_options(cobun-windows-sandbox-helper PRIVATE /W4 /WX /permissive-)
  target_compile_options(cobun-windows-sandbox-probe PRIVATE /W4 /WX /permissive-)
else()
  target_compile_options(cobun-windows-sandbox-helper PRIVATE -Wall -Wextra -Wpedantic -Werror)
  target_compile_options(cobun-windows-sandbox-probe PRIVATE -Wall -Wextra -Wpedantic -Werror)
endif()

enable_testing()
add_test(
  NAME rejects_invalid_protocol
  COMMAND cobun-windows-sandbox-helper --orbit-sandbox-protocol 2
)
set_tests_properties(rejects_invalid_protocol PROPERTIES WILL_FAIL TRUE)

add_test(
  NAME rejects_missing_command
  COMMAND cobun-windows-sandbox-helper
    --orbit-sandbox-protocol 1
    --cwd "${CMAKE_BINARY_DIR}"
    --network deny
)
set_tests_properties(rejects_missing_command PROPERTIES WILL_FAIL TRUE)

add_test(
  NAME rejects_relative_executable
  COMMAND cobun-windows-sandbox-helper
    --orbit-sandbox-protocol 1
    --cwd "${CMAKE_BINARY_DIR}"
    --network deny
    -- cmd.exe /c exit 0
)
set_tests_properties(rejects_relative_executable PROPERTIES WILL_FAIL TRUE)

add_test(
  NAME launches_appcontainer_process_with_disjoint_roots
  COMMAND cobun-windows-sandbox-helper
    --orbit-sandbox-protocol 1
    --cwd "${CMAKE_BINARY_DIR}"
    --network deny
    --read-only "${CMAKE_SOURCE_DIR}"
    --writable "${CMAKE_BINARY_DIR}"
    -- "$<TARGET_FILE:cobun-windows-sandbox-probe>"
)
