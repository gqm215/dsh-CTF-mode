$response = @{ args = @($args) }
[Console]::Out.Write((ConvertTo-Json -Compress -InputObject $response))
