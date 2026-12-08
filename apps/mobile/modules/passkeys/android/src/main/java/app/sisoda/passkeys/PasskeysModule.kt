package app.sisoda.passkeys

import android.app.KeyguardManager
import android.content.Context
import android.os.Build
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.CreateCredentialCancellationException
import androidx.credentials.exceptions.CreateCredentialException
import androidx.credentials.exceptions.CreateCredentialNoCreateOptionException
import androidx.credentials.exceptions.CreateCredentialProviderConfigurationException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.NoCredentialException
import androidx.credentials.exceptions.domerrors.AbortError
import androidx.credentials.exceptions.domerrors.InvalidStateError
import androidx.credentials.exceptions.domerrors.NotAllowedError
import androidx.credentials.exceptions.publickeycredential.CreatePublicKeyCredentialDomException
import androidx.credentials.exceptions.publickeycredential.GetPublicKeyCredentialDomException
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Codes the app turns into messages (src/passkeys.ts).
private fun failure(code: String, cause: Throwable? = null) = CodedException(code, cause?.message ?: code, cause)

class PasskeysModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw failure("FAILED")

  private fun playServices() =
    GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context) == ConnectionResult.SUCCESS

  // Passkeys need a screen lock to verify the person, and before Android 14 Google Password Manager
  // (Play Services) is the only provider; from 14 on other password managers can stand in.
  private fun checkDevice() {
    if (!context.getSystemService(KeyguardManager::class.java).isDeviceSecure) throw failure("NO_SCREEN_LOCK")
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE && !playServices()) throw failure("NO_PLAY_SERVICES")
  }

  private fun noProvider(cause: Throwable, code: String) = failure(if (playServices()) code else "NO_PLAY_SERVICES", cause)

  override fun definition() = ModuleDefinition {
    Name("SisodaPasskeys")

    AsyncFunction("create") Coroutine { requestJson: String ->
      checkDevice()
      try {
        val response = CredentialManager.create(context)
          .createCredential(appContext.throwingActivity, CreatePublicKeyCredentialRequest(requestJson))
        (response as CreatePublicKeyCredentialResponse).registrationResponseJson
      } catch (e: CreateCredentialException) {
        throw when {
          e is CreateCredentialCancellationException -> failure("CANCELLED", e)
          e is CreatePublicKeyCredentialDomException && (e.domError is NotAllowedError || e.domError is AbortError) -> failure("CANCELLED", e)
          e is CreatePublicKeyCredentialDomException && e.domError is InvalidStateError -> failure("EXISTS", e)
          e is CreateCredentialNoCreateOptionException || e is CreateCredentialProviderConfigurationException -> noProvider(e, "NO_PROVIDER")
          else -> failure("FAILED", e)
        }
      }
    }

    AsyncFunction("get") Coroutine { requestJson: String ->
      checkDevice()
      try {
        val response = CredentialManager.create(context)
          .getCredential(appContext.throwingActivity, GetCredentialRequest(listOf(GetPublicKeyCredentialOption(requestJson))))
        (response.credential as PublicKeyCredential).authenticationResponseJson
      } catch (e: GetCredentialException) {
        throw when {
          e is GetCredentialCancellationException -> failure("CANCELLED", e)
          e is GetPublicKeyCredentialDomException && (e.domError is NotAllowedError || e.domError is AbortError) -> failure("CANCELLED", e)
          e is NoCredentialException -> noProvider(e, "NO_CREDENTIAL")
          e is GetCredentialProviderConfigurationException -> noProvider(e, "NO_PROVIDER")
          else -> failure("FAILED", e)
        }
      }
    }
  }
}
